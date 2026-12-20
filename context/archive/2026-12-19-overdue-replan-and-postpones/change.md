---
change_id: overdue-replan-and-postpones
title: Overdue tasks roll over to today with a reason, and postpone counts (S-06)
status: archived
created: 2026-12-19
updated: 2026-12-20
archived_at: 2026-12-20T07:21:35Z
---

## Notes

Roadmap S-06 (FR-024, FR-028). Planned 2026-12-19 after S-05's review fixes; S-04/S-05 production setup still waits for the owner's keys.

Owner decisions (2026-12-19): the roll-over moves the due date (a logged, undoable exception to "never change owner-set dates"); every roll-over counts once and adds its days; owner edits count only when the due date moves later; a nightly server job does it; overflow stays in "Doesn't fit today"; fixed-wording reason; row badge + task history, chronic at 3+.

Owner decisions (2026-12-19, plan walkthrough): no Undo back to the past date — a rolled-over task offers Move to… (tomorrow or later) instead, and the chosen date replaces the roll-over as one postponement with days to the chosen date. Production deploy and iPhone checks are part of this change (Phase 4). The S-05 production setup this note waited for is done.

Plan approved by the owner on 2026-12-19. Implementation starts after S-05 is archived.

Deviation (phase 1): Move to… replaces the roll-over once — only while the roll-over has not been rescheduled. A second move of the same task, even the same day, is a new owner postponement (the plan said "still sits on the roll-over's date", which a rescheduled roll-over also matches).

### Accepted behaviour (impl-review 2026-12-20, F4)

A task ticked off offline before midnight whose completion syncs only after the 00:05 roll-over keeps that night's roll-over and its one postponement. Accepted: rare for one owner, since the phone usually syncs within seconds.
