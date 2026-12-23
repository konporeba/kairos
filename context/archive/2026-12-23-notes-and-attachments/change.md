---
change_id: notes-and-attachments
title: Notes and attachments
status: archived
created: 2026-12-23
updated: 2026-12-23
archived_at: 2026-12-23T13:32:22Z
---

## Notes

Roadmap S-15 (FR-013): the owner adds plain-text notes (links clickable) and file attachments (images, PDFs, common office/text files) to a task. First use of Supabase Storage: a private bucket, owner-only policies, tool tokens refused. Free plan: images compressed on the device (2400 px, JPEG 0.8), 10 MB per file, storage used shown on Account (warn at 800 MB, refuse past 1 GB). Overwritten notes are kept in a note history; removed attachments and those of deleted tasks are purged after 30 days by a scheduled job; the Pi backup mirrors the bucket. Prerequisite S-02 is archived.
