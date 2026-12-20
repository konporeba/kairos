---
change_id: meeting-action-items
title: Meeting action items
status: implementing
created: 2026-12-20
updated: 2026-12-20
archived_at: null
---

## Notes

<!-- Free-form notes for this change: links, ad-hoc context, decisions that don't belong in research/frame/plan. -->

### Decisions during implementation

- 2026-12-20, phase 2: meetings others shared with the owner are read, but only items naming the owner as the one committing are imported (see `wispr-contract.md`).
- Phase 2 settle rule follows the live contract: read when Wispr marks the meeting `finalized`; without that flag 20 min after the end; a meeting still not finalized 12 h after it ended is read as it is. Search window: 4 h before the last checked point, which stays at the earliest meeting still being written.
- One transient Wispr error is an ok run ("retrying"); two in a row fail the run (`wispr_connections.failures`).

### Production checklist

- Function secret `KAIROS_APP_ORIGINS` (phase 1).
- Vault secret `kairos_meeting_notes_url` = `https://<project>.supabase.co/functions/v1/meeting-notes` (phase 2; `kairos_cron_secret` exists already).
- Deploy functions `wispr-auth` and `meeting-notes`; `ANTHROPIC_API_KEY` is already a function secret.
