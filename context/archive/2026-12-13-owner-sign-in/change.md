---
change_id: owner-sign-in
title: Owner-only sign-in with iPhone Face ID lock
status: archived
created: 2026-12-13
updated: 2026-12-14
archived_at: 2026-12-14T16:20:14Z
---

## Notes

Roadmap F-02. Builds on the auth/session/PIN-gate patterns from Cal Tracker (`konporeba/personal-nutrition-tracker`: `src/lib/supabase[.web].ts`, `src/lib/session.ts`, archived `pin-access-gate` and `synced-data-backbone` plans).

## Implementation notes

Decisions made during implementation that differ from or add to the plan:

- **Lock behaviour**
  - No Face ID right after a password sign-in. The launch lock applies only when a stored session existed at launch, even if an older Face ID record is still stored.
  - "Lock now" and "Turn off Face ID lock" appear in Account only once Face ID is on for the device.
  - Browsers without a Face ID/Touch ID platform authenticator, or without HTTPS, never lock.
  - While locked, the app stays mounted under the lock screen, hidden and unreachable, so drafts and navigation survive a lock (review F1).
  - After a password unlock, the old Face ID record is cleared before Face ID is offered again (review F2).
- **Sign-in errors:** results carry a `reason` (credentials / offline / rate_limited / server), and HTTP 429 shows its own message.
- **Seed guard:** `supabase/seed.sql` refuses to run when `auth.users` already has rows.
- **Approved deviations**
  - Supabase CLI v3 writes `supabase/config.jsonc` instead of `config.toml`.
  - The local stack uses ports 553xx, because another project occupies 543xx.
  - The native client stores its session in expo-sqlite localStorage, per the current Expo guide, instead of AsyncStorage plus the URL polyfill.
  - `tsconfig.json` sets `types: ["jest"]`, because TypeScript 6 no longer picks up `@types` packages automatically.
  - Sign-out everywhere reports when the server couldn't be reached.
- **Domains:** a new domain starts signed out, because the session and the Face ID record are stored per domain. The plan's Migration Notes say otherwise.
