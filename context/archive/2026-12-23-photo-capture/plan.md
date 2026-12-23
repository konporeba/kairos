# Photo Capture Implementation Plan

## Overview

Roadmap S-14 (PRD FR-005): the owner captures a photo or screenshot with a note and gets a task built from its content. The task is saved on the device at once, with the photo kept as its first attachment (S-15). A server function then reads the uploaded photo with Claude vision, as the app's AI, and fills the task in one batch that is logged in AI activity and can be undone. A photo can also be read onto a task that already exists, where the AI only adds and never replaces.

## Current State Analysis

- **Capture** (S-01): `capture-bar.tsx` saves through `sync-engine.ts` `capture()` device-first. After the push, `requestSort` (`sync-engine.ts:552`) asks `ai-sort` to sort the new task; the 5-minute sweep catches the rest. The empty capture bar already links to "From meeting notes" (`capture-bar.tsx:139-149`).
- **Image reading** (S-05): `read-calendar` gets a base64 image in the request body, reads it with Haiku vision (`CLAUDE_MODEL`, `messages.parse` with a zod schema), never stores it and has no confirm step. It caps images at 4 MB and accepts jpeg, png and webp (`read-calendar/read.ts:13-14`). It runs with the shared client's 8 s timeout (`_shared/claude.ts:34-36`), which is too short for vision. A per-request `{ timeout, maxRetries }` override exists (`task-research/research.ts:335`).
- **Attachments** (S-15):
  - Photos are compressed on the device to a 2400 px long side, JPEG 0.8 (`attachment-prepare.ts`).
  - The queue (`attachment-queue-core.ts`) uploads the file first, then queues the `task_attachments` row. On web it keeps unsent files in IndexedDB, so offline capture works on the Home Screen app.
  - `sync.apply_task_attachment_change` refuses a row whose file isn't uploaded. The bucket path is `<owner_id>/<file_id>`.
  - No edge function downloads from Storage yet. The service role bypasses the owner policies.
- **The app's AI writes:**
  - `apply_ai_sort` (`20270111110000_research_hint_once.sql:6`) writes through `sync.apply_task_change` with source `ai`, logs `ai_changes` before/after, and allows only title, list, tags, importance, urgency, keywords and research hint.
  - `import_meeting_tasks` (`20261229100000_meeting_notes.sql:456`) inserts tasks directly with `ai` stamps and `created` rows. It also writes the "keep?" mark: an `ai_changes` row with field `keep`, kind `suggested`, set when confidence is below 0.67.
  - `save_breakdown` (`20270110100000_task_breakdown.sql:19`) inserts subtasks with `ai` stamps and `created` rows in one batch.
- **Two refusals in the merge:**
  - `sync.apply_task_change` refuses dates from source `ai`.
  - Since review F8 (`20270117130000_notes_owner_only.sql:97-99`) it also refuses notes from source `ai`.
- **Undo** (`sync-engine.ts` `undoAi`, `ai-changes.ts` `canUndo`): a field row is undone by an owner edit back to `before`; a `created` row deletes an untouched task. The "keep?" label is hard-coded "From meeting · keep?" (`ai-changes.ts:131`).
- **Run and sweep pattern** (S-28):
  - `research_runs` holds the status, attempts, `claimed_at`, error and result.
  - `claim_research` claims stale runs with `for update skip locked` (at most 2 attempts).
  - `jobs.research_sweep()` posts to the function every 5 minutes using Vault secrets.
  - The function writes `job_runs`. The device polls the run and shows a failure with a retry button.
- **Task source**: `task-source.tsx` shows a source only for meeting notes (`meetingNoteId`).

## Desired End State

On Today or any list, the owner taps **Add photo** on the capture bar, picks or takes a photo, and keeps whatever they typed as the note. The task appears at once, titled with the note or "Photo from 23 Dec", with the photo attached and "Reading the photo…" shown on it.

Seconds later, or once back online, the reading lands as one batch logged in AI activity:
- a clearer title, if the owner hasn't edited it;
- the photo's details added to the notes;
- empty dates filled;
- any further items as subtasks;
- "Photo · keep?" when the AI is unsure.

AI sort runs after the reading. Undo in AI activity reverts the batch.

On an open task, **Read a photo** adds a photo whose items become new subtasks, whose details are appended to the notes, and which fills empty dates; the title and every owner-set field stay. If a photo can't be read after the retries, the task stays as saved and shows "Couldn't read the photo" with **Try again**. Every capture shows "From a photo" in its source line. The `photo-reading` sweep appears on Account → Scheduled jobs.

Verify with: pgTAP, Deno and Jest suites; the manual capture flow on the iPhone Home Screen app, online and offline; and a hand check of the prompt on a small set of sample photos.

### Key Discoveries:

- Reading starts reliably through a trigger on the attachment row, which is accepted only after its file is uploaded (`task_attachments.sql:158`). An offline capture therefore starts its reading when its row syncs, without the device having to remember anything.
- AI sort would claim a fresh photo capture before the photo is read (`claim_ai_sort`, `20261219120000_ai_sort_review_fixes.sql:234`). It must skip a photo capture until its reading has finished, or for at most 1 day.
- Fast path to copy: `requestProcess` (`sync-engine.ts:534-544`) starts processing of pasted meeting notes right after the push; the server sweep is the fallback.
- The first service-role Storage download: `db.storage.from('attachments').download(file_path)`.

## What We're NOT Doing

- Several tasks from one photo: further items become subtasks of the one task.
- Share sheet, widget or Siri capture (FR-002, which needs a native build).
- Reading a photo that is already attached; "Read a photo" adds a new one.
- A proposal or review step before applying; the result applies at once and can be undone.
- Offline photo capture in the native iPhone build, where the S-15 queue refuses offline files (native builds are deferred).
- Changing calendar screenshots (S-05): they stay unstored, read on the device's request.
- Photos over 4 MB after compression are not shrunk on the server (Deno's 2 s CPU limit); they end as "too large to read".
- Duplicate merging with other sources (S-16).
- Any wider change to F8: only `apply_photo_reading` may add AI notes, by appending.

## Implementation Approach

The capture follows quick capture: device-first save, then AI.

1. The device saves the task with `capture_kind = 'photo'` and queues the photo as its attachment, with `read_mode` set to `new`, or to `add` on an open task.
2. When the attachment row reaches the server, a trigger queues a `photo_readings` row.
3. The device's sync engine fires `read-photo` at once; the 5-minute sweep catches anything missed.
4. `read-photo` downloads the photo, reads it with Haiku vision, and passes the reading to `apply_photo_reading`, a service-role SQL function that writes everything as the app's AI in one batch.
5. Then it asks AI sort to sort the task.

The two merge refusals stay in force everywhere else: `apply_photo_reading` writes notes (append only) and empty dates directly, with the checks below, and logs each value.

## Critical Implementation Details

- **Ordering with AI sort.** The task syncs before its photo, and offline often minutes or hours earlier. `claim_ai_sort` must skip a task with `capture_kind = 'photo'` captured less than 1 day ago until a reading for it is `done` or `failed`. `read-photo` then sorts it (`sortOwnerTasks`, as `agent-deps.ts` `sortCreated` does). Otherwise AI sort tidies the title first, and the reading can no longer replace it.
- **The title rule.** The reading may set the title only in `new` mode, and only while the title is exactly as captured: the same rule as `titleUntouched` in `ai-sort/sort.ts:77`, checked in SQL at apply time, not at read time.
- **Stamps.** Each value is stamped just after the task's newest edit, as `apply_ai_sort` does (`:60-62`), so a later owner edit still wins.
- **Notes append.** The new details go after the existing notes with a blank line between, and the result is capped at 20,000 characters (the details are cut, never the owner's text). Keep the replaced text with `sync.save_note_version(task, old, 'ai')` and log before/after. Skip the append when the owner edited the notes after the reading started.

## Phase 1: Readings in the Database

### Overview

Schema, the trigger, claim and finish, the apply function, AI sort waiting for readings, and the sweep job, all tested in pgTAP.

### Changes Required:

#### 1. Photo captures and the reading queue

**File**: `supabase/migrations/20270118090000_photo_readings.sql`

**Intent**:
- Mark photo captures on tasks.
- Let an attachment ask for a reading.
- Queue and track readings, as research runs do.

**Contract**:
- `tasks.capture_kind text null check (capture_kind in ('photo'))`: owner-set on insert only, granted for insert.
- Redefine `sync.apply_task_change` from `20270117130000_notes_owner_only.sql`, adding only `capture_kind`: allowed on insert from the owner, ignored on update, refused from `ai`.
- `task_attachments.read_mode text null check (read_mode in ('new','add'))`: insert only. Redefine `sync.apply_task_attachment_change` from `20270117100000` to accept it, only for image types.
- `public.photo_readings(id, owner_id, task_id fk cascade, attachment_id fk cascade unique, mode, status queued|running|done|failed, attempt smallint, claimed_at, error, model, created_at, finished_at)`:
  - RLS lets the owner select only, plus "no tool tokens".
  - Indexes on pending readings and on (task_id, created_at desc).
- Trigger `after insert on task_attachments when (read_mode is not null)`: security definer; queues one reading.
- `public.retry_photo_reading(p_reading uuid)`:
  - Owner only. It resets a `failed` reading to `queued` with `attempt = 0`.
  - 55000 if the reading isn't failed. At most 10 retries a day per owner.
- `public.claim_photo_reading(p_reading uuid, p_sweep boolean)`:
  - Service role only.
  - Claims queued readings, or running ones claimed more than 3 minutes ago with `attempt < 2`, using `for update skip locked`.
  - The sweep takes at most 3, and marks stale readings at attempt ≥ 2 as `failed` with "didn't finish in time".
- `public.finish_photo_reading(p_reading uuid, p_status text, p_error text, p_model text)`: service role only; writes only while the reading is `running`.

#### 2. Applying a reading as the app's AI

**File**: `supabase/migrations/20270118100000_apply_photo_reading.sql`

**Intent**: Write one reading onto its task in one undoable batch, with every rule from the decisions above.

**Contract**:
- `public.apply_photo_reading(p_reading uuid, p_reading_json jsonb) returns jsonb` (`{batch_id, applied: [...], subtasks}`): service role only. One transaction; `batch_id` = the reading id.
- Input: `{title?, details?, due_date?, due_time?, start_date?, items: [text], confident: boolean}`.
- **Title:** written only in `new` mode and while the title equals `raw_input` and no owner title stamp exists. It goes through `sync.apply_task_change` with source `ai` and gets an `applied` row.
- **Dates:** written directly, each only if empty and not owner-set: `due_time` only together with a `due_date`, and `start_date` only when no start is set. Each gets an `applied` row.
- **Notes:** appended as described under Critical Implementation Details, with an `applied` row.
- **Subtasks:** at most 10 items, each at most 200 characters. They are inserted as in `save_breakdown` (`ai` stamps, `parent_id`, `ai_sorted_at` set), one `created` row each. Items matching an existing subtask title, case-insensitive, are skipped.
- **Keep:** a `keep` suggestion (kind `suggested`, as in `import_meeting_tasks`) when `confident` is false, `new` mode only.
- Skipped values are listed in the result; nothing is ever refused partway.
- Redefine `public.claim_ai_sort` from `20261219120000` with the skip for photo captures described under Critical Implementation Details.

#### 3. The sweep job

**File**: `supabase/migrations/20270118110000_photo_reading_job.sql`, `src/lib/job-health.ts`

**Intent**: Retry readings the device's call didn't finish, and report the job's health.

**Contract**:
- `jobs.photo_reading_sweep()` runs every 5 minutes via `net.http_post`, using Vault `kairos_read_photo_url` and `kairos_cron_secret`. Missing secrets write a failed `job_runs` row (`photo-reading`).
- `JOBS` gains `{ name: 'photo-reading', label: 'Photo reading', intervalMs: 5 * MINUTE_MS, graceMs: 30 * MINUTE_MS }`.

#### 4. Tests

**File**: `supabase/tests/photo_readings.test.sql`, `supabase/tests/apply_photo_reading.test.sql`

**Intent**: Prove each rule, including the counterexamples decided in planning.

**Contract**: The tests show that:
- an attachment with `read_mode` queues exactly one reading, and a non-image refuses `read_mode`;
- the owner can read but not write readings, and tool tokens are refused;
- claim, stale-claim and max-attempt behave as described; retry is owner-only and capped;
- the title is replaced only while untouched and only in `new` mode;
- owner-set dates are kept and empty dates filled;
- notes are appended with a version, and the owner's text is never cut;
- `add` mode never changes the title;
- subtasks are created as `created` rows and duplicates are skipped;
- "keep?" appears only when unsure;
- AI sort skips a fresh photo capture until its reading has finished, and sorts one older than 1 day;
- missing Vault secrets give a failed run;
- F8 still refuses `ai` notes through `apply_changes`.

### Success Criteria:

#### Automated Verification:

- pgTAP passes, including the readings, apply and AI sort skip tests: `npm run test:db`
- Jest passes, including the `JOBS` entry: `npm test`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- On the local stack, inserting an image attachment with `read_mode` queues a reading visible to the owner

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: The read-photo Function

### Overview

The edge function that reads a photo and applies it, called by the device and by the sweep.

### Changes Required:

#### 1. Reading logic

**File**: `supabase/functions/read-photo/read.ts` (+ `read_test.ts`)

**Intent**: Turn a photo and its task context into a reading, safely.

**Contract**:
- `readPhoto(client, { image, mediaType, note, mode, today, existing: { title, subtasks } })` returns the reading JSON from Phase 1.
- Model: Haiku (`CLAUDE_MODEL`), vision with `messages.parse` and a zod schema, `effort: 'low'`. A per-request `timeout` of 45 s and `maxRetries: 0`.
- The system prompt:
  - treats everything in the image and the note as data, never instructions;
  - writes in the photo's or note's language;
  - gives one main task plus further items as subtasks;
  - gives details as plain text with reference numbers, addresses and amounts kept exactly;
  - gives dates only when the photo states them, resolved against today;
  - in `add` mode, gives no title;
  - never invents facts.
- An unreadable or empty photo is an error ("Nothing to read in the photo"), never an empty reading.
- The output is cleaned: title ≤ 200 characters, details ≤ 2,000, at most 10 items, HH:MM times, real dates.
- Images must be jpeg, png or webp and at most 4 MB (reuse the checks from `read-calendar/read.ts`, moved to `_shared` if that stays small).

#### 2. Handler and sweep

**File**: `supabase/functions/read-photo/index.ts`, `handler.ts`, `deps.ts`, `supabase/config.jsonc`, `package.json`

**Intent**: Run one reading for the device, or a sweep for the cron job; apply it, then sort the task.

**Contract**:
- `POST { attachmentId }` with the owner's JWT claims that attachment's reading. The sweep sends `POST { sweep: true }` with `x-kairos-cron`. `verify_jwt` is off; callers are checked in the handler.
- Flow: claim, download (`db.storage.from('attachments').download`), read, `apply_photo_reading`, finish `done`, then `sortOwnerTasks` for the task.
- On error, finish the reading as `failed` with its reason when no attempt is left. Otherwise release it for the sweep.
- The sweep writes one `job_runs` row per owner, ok or failed with counts.
- Logs never include image bytes or note text.
- Add `read-photo/index.ts` to the `test:functions` type check.

### Success Criteria:

#### Automated Verification:

- Edge-function tests pass:
  - reading cleanup;
  - add mode gives no title;
  - an unreadable photo is an error;
  - size and type checks;
  - a claim conflict;
  - apply then sort;
  - a failure on the last attempt fails the reading;
  - sweep `job_runs` counts;
  - cron secret checks.

  Run: `npm run test:functions`
- pgTAP still passes: `npm run test:db`

#### Manual Verification:

- With the function served locally, a sample photo (a letter with a date and two to-dos) gives a sensible title, details, the date and the subtasks.
- A golden set of about six photos (letter, whiteboard, receipt, screenshot, blurry photo, photo with no text), read by hand, gives no invented facts.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: The App

### Overview

Capture from the capture bar and from an open task, show the reading state, and label everything.

### Changes Required:

#### 1. Data model on the device

**File**: `src/lib/tasks.ts`, `src/lib/attachments.ts`, `src/lib/sync-engine.ts`, `src/lib/sync-api.ts`, `src/lib/attachment-queue-core.ts` (+ `.web.ts`)

**Intent**: Carry `capture_kind` and `read_mode` through sync and the attachment queue, and start readings right after the push.

**Contract**:
- `Task.captureKind: 'photo' | null`, insert only.
- `TaskAttachment.readMode` and `AttachmentFields.read_mode`.
- Queued items keep `readMode`, which persists in IndexedDB across reloads.
- `capturePhoto({ note, file })` saves the task, with title and raw input set to the note or "Photo from <d MMM>" in the owner's time zone. It then queues the attachment with `readMode: 'new'` and returns the task id.
- `requestPhotoReading(sent)`, like `requestProcess`: after a push that includes attachment inserts with `read_mode`, call `api.readPhoto(attachmentId)` fire-and-forget, then sync.

#### 2. Capture bar and open task

**File**: `src/components/capture-bar.tsx`, `src/components/task-attachments.tsx`, `src/lib/photo-capture.ts` (+ test)

**Intent**: The two entry points.

**Contract**:
- **Capture bar:** "Add photo" beside "From meeting notes" offers the library, and the camera on native and on web via the file input. It uses the typed text as the note, clears the bar on success, and keeps the text on failure.
- **Open task:** "Read a photo" in the attachments section, for image types only, using `readMode: 'add'`.
- Both use `prepareAttachment`. The storage and per-task limits from S-15 apply, with the same messages.

#### 3. Reading state and labels

**File**: `src/components/photo-reading.tsx`, `src/lib/photo-reading-api.ts`, `src/components/task-source.tsx`, `src/lib/ai-changes.ts`, `src/components/ai-suggestions.tsx`, `src/app/task/[id].tsx`

**Intent**: Show what's happening with a reading, and make AI activity readable for photo readings.

**Contract**:
- The task screen fetches the latest reading for the task (not synced, like research runs). It polls every 5 s while it is queued or running, for up to 3 minutes. A photo still waiting to upload shows the queue's own state.
- States:
  - "Reading the photo…";
  - nothing once done;
  - failed: "Couldn't read the photo" plus the reason, and "Try again", which calls `retry_photo_reading` and then `api.readPhoto`.
- The source line shows "From a photo" when `captureKind === 'photo'`.
- The "keep?" label is "From photo · keep?" for a photo-reading batch.
- `FIELD_LABELS` and `describeValue` cover due date, due time and start date, which already exist, plus notes; check that labels exist for `created` subtasks.

### Success Criteria:

#### Automated Verification:

- Jest passes:
  - photo-capture helpers (placeholder title, note handling);
  - the queue keeps `readMode` across reloads;
  - `requestPhotoReading` calls once per attachment;
  - reading-state helpers;
  - labels.

  Run: `npm test`
- Typecheck and lint pass: `npm run typecheck`, `npx expo lint`
- The web build passes: `npm run build:web`

#### Manual Verification:

- In `npm run web` against the local stack:
  - Add photo with a note gives the task at once with the photo, then the reading lands as one batch, and Undo in AI activity reverts it.
  - With no note, the title is "Photo from <date>", then replaced by the reading.
  - Read a photo on an open task adds subtasks and notes, and leaves the title and owner-set dates alone.
  - Offline: the capture appears at once, and the reading lands after reconnecting.
  - An unreadable photo shows "Couldn't read the photo", and Try again works.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Production and Docs

### Overview

Ship it and record the new pieces.

### Changes Required:

#### 1. Docs

**File**: `context/foundation/infrastructure.md`, `supabase/README.md`

**Intent**: Record the read-photo function, the sweep and its Vault secret, the AI write exceptions, and the Free-plan impact.

**Contract**:
- infrastructure.md § Operational Story gains a "Photo capture (S-14)" bullet.
- supabase/README.md gains how to serve `read-photo` locally and set up `kairos_read_photo_url`.

#### 2. Deploy

**File**: none (operations)

**Intent**: Apply the migrations, deploy `read-photo` and `ai-sort`, and add the Vault secret, on the owner's approval.

**Contract**: as for S-15: `npx supabase db push --remote`, `npx supabase functions deploy read-photo ai-sort`, then `vault.create_secret(...)`.

### Success Criteria:

#### Automated Verification:

- CI passes on the PR, and the web version deploys on merge.

#### Manual Verification:

- On the iPhone Home Screen app: a photo capture with a note lands as a task with the reading, and Undo works.
- On the iPhone, offline in flight mode: the capture saves, and the reading lands after reconnecting.
- Account → Scheduled jobs shows "Photo reading" ok.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- **SQL (pgTAP):**
  - every apply rule (title untouched, empty dates only, notes append with version, add mode, subtask duplicates, keep when unsure);
  - the trigger, claim, retry cap, the AI sort skip, the F8 regression.
- **Deno:** reading cleanup and errors, the handler's claim, apply, sort and fail flow, the sweep's `job_runs`, auth.
- **Jest:** capture helpers, the persistence of the queue's `readMode`, the fast-path call, reading state, labels.

### Integration Tests:

- None are automated against the real model; prompt quality is checked by hand on the golden set (as for S-12).

### Manual Testing Steps:

1. Capture a letter photo with the note "boiler service": a task appears at once, then a clearer title, the details in the notes, the date and the subtasks.
2. Undo the batch in AI activity: the title, notes and dates revert, and the subtasks are deleted.
3. Capture a photo offline, then reconnect: the reading lands.
4. Read a photo onto an existing task with an owner-set date: the date stays, and subtasks are added.
5. Capture a photo with no text: "Couldn't read the photo", and Try again.

## Performance Considerations

- One Haiku vision call per photo, at about 1,600 px effective resolution: cheap and bounded by the 45 s timeout. The device and the sweep share the 2-attempt limit.
- Storage: one compressed photo per capture, a few hundred KB of the 1 GB, already counted by the S-15 storage summary.
- Egress: one download per reading, a few hundred KB.

## Migration Notes

All migrations are additive: two nullable columns, a new table, and redefined functions with behaviour kept: the existing suites for `apply_task_change`, `apply_task_attachment_change` and `claim_ai_sort` must still pass unchanged. No backfill: existing tasks have no `capture_kind`.

## References

- Image reading: `supabase/functions/read-calendar/`, `src/components/calendar-import.tsx`
- Attachments: `src/lib/attachment-queue-core.ts`, `supabase/migrations/20270117100000_task_attachments.sql`
- AI write patterns: `apply_ai_sort` (`20270111110000_research_hint_once.sql`), `import_meeting_tasks` (`20261229100000_meeting_notes.sql`), `save_breakdown` (`20270110100000_task_breakdown.sql`)
- Run and sweep: `research_runs` (`20270111090000_research.sql`), `task-research/`
- F8: `supabase/migrations/20270117130000_notes_owner_only.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Readings in the Database

#### Automated

- [x] 1.1 pgTAP passes incl. readings, apply rules and AI sort skip — f658b24
- [x] 1.2 Jest passes incl. JOBS entry — f658b24
- [x] 1.3 Typecheck and lint pass — f658b24

#### Manual

- [x] 1.4 An attachment with read_mode queues a reading locally — f658b24

### Phase 2: The read-photo Function

#### Automated

- [x] 2.1 Edge-function tests pass for read-photo — adf2c81
- [x] 2.2 pgTAP still passes — adf2c81

#### Manual

- [x] 2.3 A sample letter photo reads sensibly — adf2c81
- [x] 2.4 Golden photo set shows no invented facts — adf2c81

### Phase 3: The App

#### Automated

- [x] 3.1 Jest passes for capture, queue, reading state and labels — b49e90c
- [x] 3.2 Typecheck and lint pass — b49e90c
- [x] 3.3 Web build passes — b49e90c

#### Manual

- [x] 3.4 Add photo with a note lands as one undoable batch — b49e90c
- [x] 3.5 No-note capture gets a placeholder, then the reading's title — b49e90c
- [x] 3.6 Read a photo on an open task only adds — b49e90c
- [x] 3.7 Offline capture reads after reconnecting — b49e90c
- [x] 3.8 Unreadable photo shows failure and Try again works — b49e90c

### Phase 4: Production and Docs

#### Automated

- [x] 4.1 CI passes and the web version deploys — 928f1e9

#### Manual

- [x] 4.2 iPhone photo capture reads and Undo works — 928f1e9
- [x] 4.3 iPhone offline capture reads after reconnecting — 928f1e9
- [x] 4.4 Photo reading job shows ok on Account — 928f1e9
