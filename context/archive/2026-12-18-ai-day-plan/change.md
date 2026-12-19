---
change_id: ai-day-plan
title: AI day plan with time slots around meetings from a calendar screenshot (S-05)
status: archived
created: 2026-12-18
updated: 2026-12-19
archived_at: 2026-12-19T21:22:08Z
---

## Notes

Roadmap S-05 (US-01, FR-021, FR-035). Planned 2026-12-18 while S-04's production setup waits for the owner's keys.

### Deviations in phase 1

- No start-before-end checks in the database: two devices can each edit one end of a range, and a merged row that broke a check would block the outbox. The Account screen validates hours; the planner will ignore ranges that make no sense.
- A day plan's id is derived on the device from the owner and the date (same on every device), so two devices planning one day offline write to one row; the unique `(owner_id, plan_date)` index stays as a safety net.
- `owner_settings.id` is a generated copy of `owner_id`, so settings sync like any other entity.
- "Today" still follows the device's clock (as the rest of the app does), not `owner_settings.time_zone`.
