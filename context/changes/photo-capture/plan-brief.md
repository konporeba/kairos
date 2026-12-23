# Photo Capture — Plan Brief

> Full plan: `context/changes/photo-capture/plan.md`

## What & Why

Roadmap S-14 (PRD FR-005): the owner captures a photo or screenshot with a note and gets a task built from its content. On busy days, a letter, a whiteboard or a screenshot is often the fastest way to record a commitment. Capture must stay instant and must never depend on the AI.

## Starting Point

Kairos already reads calendar screenshots with Claude vision (S-05; the image is never stored) and keeps files on tasks through an offline-capable upload queue (S-15). Quick capture saves on the device before any AI step, and AI sort fills the rest. Meeting notes (S-12) already turn content into tasks with a "keep?" mark when unsure.

## Desired End State

"Add photo" on the capture bar saves a task at once: titled with the note, or "Photo from <date>", with the photo attached. Seconds later, or once back online, the reading lands as one batch logged in AI activity, which can be undone:
- a clearer title, if the owner hasn't touched it;
- the photo's details in the notes;
- empty dates filled;
- further items as subtasks;
- "keep?" when unsure.

"Read a photo" on an open task only adds. A photo that can't be read shows "Couldn't read the photo" with Try again.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
|---|---|---|
| Tasks per photo | One task; further items become subtasks | The capture stays one visible, instantly saved thing; nothing is split or lost. |
| Owner's note | Treated like quick capture: the AI may improve an untouched title, never an owner-set date, list or priority | The same rule as every other capture, and the PRD hard rule. |
| Keep the photo | Yes, as the task's first attachment, with "From a photo" in the source line | The PRD says originals stay attached; the owner can check what the AI read. |
| Entry points | Capture bar, and "Read a photo" on an open task | Where capture already happens, plus photos that arrive later. |
| Review step | None: applied at once and undoable, with "keep?" when unsure | No extra tap on a busy day; matches quick capture and meeting notes. |
| Failure | Saved now, read later (offline too); the server retries, then "Couldn't read the photo" with Try again | Nothing is lost and nothing waits on the AI. |
| Open task | Add, never replace: new subtasks, appended notes, empty dates | It can't damage a task the owner has already shaped. |
| AI notes (F8) | One exception: only photo readings may append to notes, with a note version, logged and undoable | Details such as reference numbers become searchable; everything else stays refused. |

## Scope

**In scope:**
- Photo readings in the database, with the trigger, claim, retry and sweep.
- `apply_photo_reading`, the AI write path.
- The `read-photo` edge function (Haiku vision, 45 s timeout).
- AI sort waiting for readings.
- The capture-bar and open-task entry points, the reading state, and the labels.
- Docs and the production deploy.

**Out of scope:**
- Several tasks per photo, and the share sheet or widget (native build).
- Reading an already-attached photo, and a proposal step.
- Native offline capture.
- Changes to calendar screenshots.
- Server-side image resizing.
- Merging with other sources (S-16).

## Architecture / Approach

1. The device saves the task (`capture_kind = 'photo'`) and queues the photo with `read_mode`.
2. When the attachment row reaches the server, a trigger queues a `photo_readings` row.
3. The sync engine fires `read-photo` at once; a 5-minute sweep is the fallback.
4. `read-photo` downloads the photo from private storage, reads it with Haiku vision, and calls `apply_photo_reading`. This service-role SQL function writes the title (through the normal merge), empty dates and appended notes (directly, with checks), subtasks and "keep?" as one batch logged in AI activity.
5. Then it runs AI sort, which skips photo captures until their reading has finished.

## Phases at a Glance

| Phase | What it delivers | Key risk |
|---|---|---|
| 1. Readings in the database | Schema, trigger, claim and retry, `apply_photo_reading`, the AI sort skip, the sweep job, pgTAP | The two deliberate exceptions to the AI write rules must stay narrow. |
| 2. The read-photo function | Vision reading, apply then sort, sweep with `job_runs` | Prompt quality: invented facts or dates. Mitigated with a hand-checked set of sample photos. |
| 3. The app | Add photo, Read a photo, reading state, source and AI activity labels | The offline flow across the queue, sync and the trigger. |
| 4. Production and docs | Deploy, Vault secret, docs, iPhone checks | Deploy steps that need the owner's approval. |

**Prerequisites:** S-04 (AI sort) and S-15 (attachments) are done and deployed.
**Estimated effort:** about 3–4 sessions across 4 phases.

## Open Risks & Assumptions

- Photos are at most 4 MB after on-device compression (2400 px, JPEG 0.8); larger ones end as "too large to read" rather than being shrunk on the server.
- Haiku vision is assumed good enough for letters, receipts and screenshots; the hand-checked set in Phase 2 confirms or changes the model choice.
- The Pi backup update from S-15 is still pending; it doesn't block this change.

## Success Criteria (Summary)

- A photo capture appears on the task list at once, online or offline, with the photo attached.
- The reading lands as one batch the owner can undo, never overriding what they set by hand.
- Nothing is lost when the AI fails: the task stays, with "Couldn't read the photo" and Try again.
