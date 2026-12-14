---
change_id: web-app-delivery-pipeline
title: Kairos Home Screen web app with CI/CD to Cloudflare Workers
status: archived
created: 2026-12-13
updated: 2026-12-14
archived_at: 2026-12-14T16:12:31Z
---

## Notes

Roadmap F-01. Ports Cal Tracker's Home Screen shell (`src/app/+html.tsx`, `public/manifest.json`, `netlify.toml` cache/security headers) to single-page output on Cloudflare Workers; adds the service worker and update flow Cal Tracker never had. Runs in parallel with `owner-sign-in` (both touch `src/app/_layout.tsx`).
