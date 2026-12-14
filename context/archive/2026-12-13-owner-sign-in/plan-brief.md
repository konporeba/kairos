# Owner-only Sign-in with iPhone Face ID Lock — Plan Brief

> Full plan: `context/changes/owner-sign-in/plan.md`

## What & Why

Roadmap foundation F-02: before any task is stored, Kairos needs a sign-in that only the owner can pass, owner-only data access from the first table, and the PRD's biometric unlock on each iPhone open. Getting this right first means owner-only access is never retrofitted onto real data.

## Starting Point

A fresh Expo SDK 58 scaffold with no backend, auth, data or tests. Cal Tracker (`konporeba/personal-nutrition-tracker`) already proved the owner-session pattern on the same stack (platform-split Supabase client, persisted one-time sign-in, pre-provisioned owner, device-local PIN gate) but left biometric unlock out of scope.

## Desired End State

The owner signs in once per device with email + password (Keychain autofill) and stays signed in. On iPhone/iPad, Kairos opens locked on fresh launch and after more than 5 minutes away; a tap unlocks with Face ID, falling back to the passcode, then to password re-entry that re-registers Face ID without signing out. Sign-ups are impossible, a second account or anonymous request sees nothing, and an Account screen offers sign out (this device / everywhere) and Lock now.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Sign-in method | Email + password, pre-created owner, sign-ups off | Works inside the iPhone Home Screen app (magic links land in Safari) and is proven in Cal Tracker without beta features. |
| Biometric unlock | Device-local WebAuthn Face ID lock over the session | Standard browser API, works offline for today's plan; Supabase passkeys/MFA are still beta. |
| When it locks | Fresh launch, or more than 5 min in background (strictly > 5:00) | Private when the phone is set down, painless for quick app switches during capture. |
| Fallback | iPhone passcode, then password re-proof that re-enrols | Never locked out and never loses the session (Cal Tracker's forgot-PIN lesson). |
| Desktop | Never locks — iPhone/iPad only | Owner's choice; PRD only requires the iPhone lock. |
| Owner-only proof | `owner_settings` (time zone) as first table + DB tests, incl. "every table has RLS" guard | Proves the rule on real data and guards every future table; S-01 needs the time zone anyway. |
| Testing precedent | pgTAP DB tests + jest-expo unit tests + iPhone walkthrough | Quality-first: every later slice inherits real automated checks. |
| Sign-out | This device + everywhere | Covers a lost phone holding email and meeting content. |

## Scope

**In scope:** Supabase CLI project (local + hosted EU), sign-ups off, owner seed, `owner_settings` with RLS, pgTAP tests; Supabase clients and session hook; sign-in screen, root gate, Account screen; Face ID enrolment, lock screen, 5-minute rule, fallback, Lock now; jest-expo setup; AGENTS.md and setup notes.

**Out of scope:** desktop lock; native biometrics; passkey sign-in, magic links, OAuth; server-verified unlock; failed-attempt lockout; task tables and offline queue (S-01); AI tool access (S-18); heartbeat/backups (F-03); CI and deploy (F-01).

## Architecture / Approach

Supabase CLI migrations own schema, RLS and auth config. The client ports Cal Tracker's `supabase.ts`/`supabase.web.ts` and session hook. The lock is a pure, unit-tested policy module (when to lock) plus a platform adapter (WebAuthn on web, stub on native), composed in a provider inside the root gate: no session → sign-in; locked → lock screen; else → app.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Supabase backend and access rules | Local project, sign-ups off, owner seed, `owner_settings` + RLS, pgTAP tests | Getting the RLS convention right — every later table copies it |
| 2. Sign-in and session | Clients, persisted sign-in, root gate, Account screen with sign-outs, hosted project | Keychain autofill inside the Home Screen app; keeping secrets out of `EXPO_PUBLIC_` |
| 3. iPhone Face ID lock | jest-expo, lock policy + tests, WebAuthn adapter, enrolment, lock screen, fallback, Lock now | WebAuthn quirks in Home Screen apps; needs HTTPS to test on iPhone |
| 4. Guardrails and walkthrough | AGENTS.md rules, setup notes, end-to-end iPhone + Mac walkthrough | AGENTS.md word budget |

**Prerequisites:** Docker running (installed); a Supabase account for the hosted EU project; HTTPS for iPhone testing (F-01 preview URL or a Cloudflare quick tunnel).
**Estimated effort:** ~2–3 focused sessions across 4 phases.

## Open Risks & Assumptions

- Face ID via WebAuthn in a Home Screen app has user-reported glitches; Phase 3's manual iPhone checks are the gate. If it proves unreliable, the fallback path (passcode → password) still keeps the owner in.
- Face ID credentials are bound to the domain; moving from `*.workers.dev` to a custom domain needs one re-enrolment via password.
- Home Screen web app storage could in rare cases be cleared by iOS; the owner then signs in again via Keychain — acceptable.
- F-01 edits `src/app/_layout.tsx` in parallel; whichever lands second rebases.

## Success Criteria (Summary)

- Only the owner can sign in or read data; sign-ups and other accounts are rejected, proven by automated database tests.
- The owner signs in once per device and stays signed in; on iPhone, Face ID guards each fresh launch and each return after 5+ minutes, with no way to get locked out.
- Unit, database, lint and type checks all run green from this change onward.
