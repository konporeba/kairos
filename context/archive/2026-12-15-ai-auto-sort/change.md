---
change_id: ai-auto-sort
title: AI auto-sort with confidence, change log and undo (S-04)
status: archived
created: 2026-12-15
updated: 2026-12-19
archived_at: 2026-12-19T20:50:43Z
---

## Notes

Jev (TypeSafe AI) sorts; Claude Haiku 5.5 fixes titles and writes keywords. Plan: plan.md, brief: plan-brief.md.

### Deviations from the plan (recorded after the implementation review, 2026-12-19)

- **No preview→sort cache (review F6).** The plan had the preview cache its Jev answer by text so a capture costs one Jev call. Edge functions share no memory, so it would need a table; a capture costs two Jev calls instead (input-only billing, negligible, far inside the Free plan's invocations).
- **F5 date rule (review F7).** When an AI change would empty a date whose time the owner set, the date-clear is refused, so date and time both stay. The plan said "clear the time only if it is not owner-set"; refusing is stricter and keeps the owner's time.
- **Learning runs before each sort batch (review F7)**, not after, so the batch uses the latest bars.
- **`ai_changes` stamp columns stay owner-writable (review F7).** `sync.apply_ai_change_change` runs as the owner (security invoker) and writes `field_edited_at`/`field_source` with the status; RLS still limits it to the owner's rows and the check constraint to valid statuses. The server-only sort columns on `tasks` were locked down (migration 20261219120000).

### Review fixes (migration 20261219120000, 2026-12-19)

The AI marks important/urgent only as yes, and earlier AI "no" marks were reset, logged as `review-fix-f1` changes (F1). Suggestions close when their field moves on, and tags are accepted as an addition (F2). The owner beats an AI-set value whatever the stamps, except a re-sent capture (F3). Runs stop starting tasks after 100 s and hand the rest back; claims last 3 minutes (F4). Tasks out of attempts retry daily, and the sweep reports them as failed (F5). Sweep crashes are recorded, and "Sort with AI" says when a task is already being sorted (F8). Corrections count only within 7 days and away from the AI's value (F9). Jev is asked about at most 50 tags, most used first, and dates use the owner's time zone (F10).
