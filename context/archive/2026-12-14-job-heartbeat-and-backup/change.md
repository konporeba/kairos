---
change_id: job-heartbeat-and-backup
title: Job heartbeat and nightly backup
status: archived
created: 2026-12-14
updated: 2026-12-15
archived_at: 2026-12-15T05:07:05Z
---

## Notes

Roadmap F-03. Every scheduled job records its runs and Kairos warns when one failed or is overdue; the first job is a verified, encrypted nightly backup run from the owner's Raspberry Pi (infrastructure.md risk register: "scheduled jobs silently stop", "no tested backup").

- 2026-12-15: check 4.5 confirmed from production `job_runs`: `nightly-backup` ok, finished 03:01:04 Europe/Warsaw, started by the Pi timer with no manual trigger.
