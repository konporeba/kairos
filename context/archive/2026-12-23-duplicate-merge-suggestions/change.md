---
change_id: duplicate-merge-suggestions
title: Duplicate merge suggestions
status: archived
created: 2026-12-23
updated: 2026-12-23
archived_at: 2026-12-23T21:43:38Z
---

## Notes

Roadmap S-16 (FR-006): when a new task looks like one the owner already has, the AI suggests merging them; nothing merges until the owner taps Merge. Every new top-level capture is checked (quick add, meetings, screenshots, AI tools, chat) against open top-level tasks, never a repeat copy. One suggestion per task at high confidence; a pair marked "Not the same" is never suggested again, and the bar learns from the owner's taps. The older task stays: it keeps what it has, empty fields are filled from the new one, notes, attachments, subtasks, checklist, logged time and the source move to it, and the new one is deleted. Merge needs a connection; one Undo, from the toast or AI activity, while it is still safe. Prerequisites S-12 and S-14 are archived; S-13 (email) was dropped.
