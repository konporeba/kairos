---
change_id: job-heartbeat-and-backup
title: Job heartbeat and nightly backup
status: implementing
created: 2026-12-14
updated: 2026-12-14
---

## Notes

Roadmap F-03. Every scheduled job records its runs and Kairos warns when one failed or is overdue; the first job is a verified, encrypted nightly backup run from the owner's Raspberry Pi (infrastructure.md risk register: "scheduled jobs silently stop", "no tested backup").
