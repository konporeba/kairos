# Meeting Action Items — Plan Brief

> Full plan: `context/changes/meeting-action-items/plan.md`

## What & Why

FR-004 / roadmap S-12: action items from the owner's Wispr Flow Notetaker meetings become Kairos tasks without typing. The owner's items become normal tasks, and items others owe become waiting-for tasks. It serves the primary success criterion "nothing lost from meetings". It also resolves PRD Open Question 3, the meeting-notes access path that blocked this slice.

## Starting Point

Nothing in Kairos accepts tasks from outside yet. Wispr Flow's only documented machine access is an official, read-only MCP server with browser OAuth, and it has no webhook. Its action items are free text in the summary, with no owner field. Kairos already has what the rest needs: Claude extraction (`read-calendar`), a sweep that sorts any unsorted task, waiting-for with a follow-up rule, and an AI change log with suggestions and undo.

## Desired End State

The owner connects Wispr Flow once from the Account screen. About 20–30 minutes after each meeting ends, its action items are tasks:
- the owner's items are normal tasks; others' are waiting-for tasks with the usual follow-up date
- an unclear owner gives the owner's task with a "Waiting for Anna?" chip
- an unsure item carries "keep?"
- every task links back to its stored meeting note

An expired sign-in shows as a failed job with Reconnect. Pasted notes and "Re-read meeting" cover what Wispr misses.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Access path | Wispr Flow official MCP server, polled | The only documented access; there is no webhook or REST API for meetings. |
| Where it runs | Supabase Edge Function on pg_cron every 10 min | Same pattern as ai-sort and reminders; doesn't depend on the Pi being on; `job_runs` shows failures. |
| Sign-in | In-app Connect/Reconnect (OAuth + PKCE, callback function) | Reconnecting from the iPhone in 30 s when the token expires. |
| Unclear owner | Owner's task, with a "Waiting for …?" chip | If in doubt, it's on the owner's plate, so nothing slips. |
| Low-confidence items | Created, marked "keep?" with Keep/Delete | Nothing lost; reuses one-tap suggestions. |
| Re-reads | Wait ≥ 20 min after end, read once, ledger by meeting id | No duplicates ever; late additions go through manual Re-read. |
| Re-read | Show extracted list, owner ticks new ones | Owner decides, so there are no AI duplicate or drop errors. |
| What's kept | Summary, notes, attendees and link; no transcript | Meets "originals stay attached" at a few KB per meeting. |
| First sync | Only meetings ending after connect | No old noise on day one. |
| Follow-up date | Same rule as manual waiting-for (earlier of +3 days or due) | One predictable rule everywhere. |
| AI failure | After 3 attempts, a fallback task "Go through action items: …" | An AI failure never hides a meeting. |
| Fallback input | Paste notes in-app, through the offline queue | Covers disconnects and meetings Wispr never recorded. |
| Testing | Fakes in CI, plus a ~10-meeting golden set run by hand | CI stays deterministic and free, while prompt quality is checked on real meetings. |

## Scope

**In scope:** Wispr connect/reconnect/disconnect, the token store, the 10-minute sweep with settle rule and ledger, Claude extraction (me/other/unclear, people, dates, confidence), an idempotent server-side import with `ai_changes` logging, the fallback task, job health, the meeting notes list and card, the task source section, Keep/Delete and "Waiting for …?" chips, undo, paste notes and Re-read.

**Out of scope:** other meeting tools, transcripts, re-reading on summary changes, backfill before connect, adaptive confidence for meeting items, cross-source merge (FR-006), writing back to Wispr, changes to `ai-sort` or the sync-path waiting-for rule.

## Architecture / Approach

The flow is pg_cron → `meeting-notes` function, then for each owner:
1. refresh the Wispr token, persisting a rotated one first
2. `search_meetings` since the last check
3. for each settled, unseen meeting, insert a `meeting_notes` row with status `pending`. That row is the saved capture.
4. claim up to 5 pending notes, run Claude extraction, then `import_meeting_tasks`: one SQL transaction, security definer, which may set waiting-for and logs `created`/`keep`/`waiting_for` rows in `ai_changes`
5. write a `job_runs` row

Tokens live in an `integrations` schema the app can't read; the device sees only a status on `owner_settings`. The existing sweep sorts the new tasks. Pasted notes are `meeting_note` rows queued through the offline queue and processed by the same pipeline.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Wispr connection | Live contract check, token store, `wispr-auth`, Account Connect/Reconnect | Wispr's real tool names or OAuth behaviour differ from third-party docs; the owner's sign-in method can't authorise |
| 2. Import pipeline | `meeting_notes`, `import_meeting_tasks`, extraction, 10-min sweep, fallback, `JOBS` entry, golden set | Owner-class accuracy on real summaries; refresh-token rotation handling |
| 3. In-app surfaces | Synced meeting notes, task source section, Keep/Delete and waiting-for chips, undo, meeting list and card | Special-casing new `ai_changes` fields without breaking existing suggestion and undo logic |
| 4. Paste & Re-read | Paste notes through the offline queue; Re-read sheet with tick-to-add | Model marking "already a task" wrongly (display only; the owner decides) |

**Prerequisites:** S-04 (AI sort) and S-11 (waiting-for) are done. The owner's Wispr account has Notetaker and MCP access. The owner provides ~10 anonymised meeting summaries for the golden set.
**Estimated effort:** ~4–5 sessions across 4 phases. Phase 2 is the largest.

## Open Risks & Assumptions

- Wispr's MCP server has no stability promise; tool names and shapes come from third-party listings until the Phase 1 check confirms them.
- If Wispr issues no refresh token, or a short-lived one, reconnects will be frequent. The status line and job warning make that visible but not automatic.
- Third parties disagree on whether email-and-password Wispr accounts can complete MCP authorisation. This is checked in Phase 1.
- Waiting ≥ 20 min after a meeting ends puts typical arrival at ~20–30 min. That is within the PRD's "15 minutes after the notes become available" only if Wispr takes ~10 min to write a summary.

## Success Criteria (Summary)

- Over a normal workday, every Notetaker action item becomes a task or waiting-for task without typing, with no duplicates.
- An expired Wispr sign-in or a failing job is visible in the app within one run, and is fixed with one tap on Reconnect.
- No AI failure hides a meeting: the owner gets the items or a "Go through action items" task.
