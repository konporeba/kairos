---
change_id: photo-capture
title: Photo capture
status: archived
created: 2026-12-23
archived_at: 2026-12-23T16:42:16Z
updated: 2026-12-23
---

## Notes

Roadmap S-14 (FR-005): the owner captures a photo or screenshot with a note and gets a task built from its content. The task is saved on the device first (note, or "Photo from <date>") with the photo as its first attachment (S-15); a server function reads the uploaded photo with Claude vision as the app's AI and fills the task in one undoable batch (title while untouched, empty dates, notes appended, further items as subtasks, "keep?" when unsure). Also "Read a photo" on an open task (add, never replace). Readings retry through a sweep; a failure shows "Couldn't read the photo" with Try again. Prerequisites S-04 and S-15 are archived.
