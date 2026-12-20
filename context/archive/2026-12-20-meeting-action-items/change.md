---
change_id: meeting-action-items
title: Meeting action items
status: archived
created: 2026-12-20
updated: 2026-12-20
archived_at: 2026-12-20T22:54:39Z
---

## Notes

<!-- Free-form notes for this change: links, ad-hoc context, decisions that don't belong in research/frame/plan. -->

### Decisions during implementation

- 2026-12-20, phase 2: meetings others shared with the owner are read, but only items naming the owner as the one committing are imported (see `wispr-contract.md`).
- Phase 2 settle rule follows the live contract: read when Wispr marks the meeting `finalized`; without that flag 20 min after the end; a meeting still not finalized 12 h after it ended is read as it is. Search window: 4 h before the last checked point, which stays at the earliest meeting still being written.
- One transient Wispr error is an ok run ("retrying"); two in a row fail the run (`wispr_connections.failures`).
- Disconnect is `POST {action:'disconnect'}` to `wispr-auth`, not `DELETE`. It forgets the tokens and the status, so Connect after a Disconnect sets a new `connected_at` and earlier meetings are not read (a reconnect after *expiry* keeps it).
- `meeting-notes {process}` reads any of the caller's pending notes, not only pastes (the sweep reads the rest anyway; it only makes them sooner).
- Re-read refreshes the stored summary and notes from Wispr when connected, so the text the first read used survives only in each task's `source_quote`.
- `meeting_notes` has two columns the plan did not list: `notes` (the owner's notes and "My to-dos", read with the summary) and `shared` (meetings others shared, phase 2 decision above).
- Review fixes (2026-12-20, `reviews/impl-review.md`):
  - Undo of a meeting-created task works only while the owner hasn't worked on it (no owner-set field, open, no subtasks); otherwise "Changed since". A delete offers a restore.
  - Re-read waits for the first read.
  - A Wispr meeting that won't load is retried until 1 h after it ended, then saved without text, but only in a run where other meetings loaded.
  - A note with no text fails its read, so the third try adds the "Go through action items" task.
  - With no end time, a meeting is read 12 h after its start.
  - Wispr refusing the client forgets it, and a refresh race can no longer leave the connection "expired" (migration `20261229130000`).
  - The device keeps 90 days of notes plus any not yet read.
  - Wispr names stay inside the prompt's data wrapper.

### Production checklist

- Function secret `KAIROS_APP_ORIGINS` (phase 1).
- Vault secret `kairos_meeting_notes_url` = `https://<project>.supabase.co/functions/v1/meeting-notes` (phase 2; `kairos_cron_secret` exists already).
- Deploy functions `wispr-auth` and `meeting-notes`; `ANTHROPIC_API_KEY` is already a function secret.
- Apply migrations `20261229120000_meeting_notes_sync` (phase 3) and `20261229130000_wispr_client_reset` (review fixes), then redeploy `meeting-notes` and `wispr-auth` (both use `_shared/wispr.ts`).
