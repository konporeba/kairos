---
change_id: weekly-review
title: Weekly review
status: archived
created: 2026-12-21
updated: 2026-12-23
archived_at: 2026-12-23T14:24:53Z
---

## Notes

Roadmap S-27 (FR-033): a weekly summary ready at a set time with a notification, and a guided in-app weekly review (wins, slipped tasks) that ends in approving next week's plan. Prerequisites S-09 (week plan) and S-26 (progress reports) are archived; S-22 (wrap-up push, plan_days) and S-11 (follow-ups) supply the push path and late follow-ups. S-21 (stuck-task decisions) is not built, so slipped tasks offer Move to…, Delete and Open only.

## Production (2026-12-21)

- `weekly-summary` and `send-reminders` deployed (`npx supabase functions deploy … --yes`), before the migrations so the job never posted to a missing function.
- Migrations 20270109090000–20270109120000 applied (`npx supabase db push --remote`). Four, not three: Phase 4 added `20270109120000_weekly_review_wins.sql` (the full wins list for "and N more").
- Vault `kairos_weekly_summary_url` created (`vault.create_secret`, via `npx supabase db query --remote`); `kairos_cron_secret` already existed. Cron job `weekly-summary` is scheduled every 5 minutes.
- Review fixes (b047238): `weekly-summary` deployed again (attempt claims, guarded saves, owner filter), then migrations 20270109130000–20270109150000 applied (column grants, job health, insert race).
