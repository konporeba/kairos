# Owner-only Sign-in with iPhone Face ID Lock — Implementation Plan

## Overview

Roadmap foundation F-02. Stand up Supabase for Kairos with sign-ups disabled and a single pre-provisioned owner, protect data with owner-only row-level security from the very first table, give the owner a one-time email + password sign-in that persists per device, and lock the iPhone app behind Face ID (fresh launch, or after more than 5 minutes in the background). Sign-out works per device and everywhere. This unlocks S-01 (first stored task), S-24 and F-03.

## Current State Analysis

- Fresh Expo SDK 58 scaffold: `src/app/_layout.tsx` renders template tabs; no backend, data, auth, tests or CI (`context/foundation/roadmap.md` Baseline).
- `app.json` `web.output` is `"server"`; F-01 (`web-app-delivery-pipeline`, running in parallel) switches it to `"single"` and deploys to Cloudflare Workers.
- No test runner exists; `AGENTS.md` names lint + typecheck as the only gate until a change adds tests — this change adds them.
- Docker 29.9.2 is installed, so the Supabase local stack can run.
- Cal Tracker (`konporeba/personal-nutrition-tracker`) solved the same owner-session shape: platform-split clients (`src/lib/supabase.ts` native with AsyncStorage + AppState refresh; `src/lib/supabase.web.ts` with browser storage), `src/lib/session.ts` (`useOwnerSession`, `signInOwner`, password re-proof without sign-out), a pre-provisioned owner, `.env` holding only `EXPO_PUBLIC_` values with owner credentials in git-ignored `.env.local`, and a device-local PIN gate. It explicitly left biometric unlock out of scope.

## Desired End State

- Supabase (local stack + hosted EU project) has sign-ups disabled and exactly one owner user. A sign-up attempt is rejected.
- `owner_settings` (owner's time zone) is the first table; only the owner can read or write their row; anonymous requests and any other authenticated user see nothing. A database test fails if any table in `public` lacks row-level security.
- On iPhone and Mac, the owner signs in once with email + password (Keychain autofill) and stays signed in across relaunches.
- On iPhone/iPad, right after first sign-in the app registers a device Face ID credential. Afterwards Kairos opens locked on every fresh launch and after more than 5 minutes in the background; a tap triggers Face ID (falling back to the device passcode). If the credential is missing or broken, re-entering the Kairos password re-registers it without signing out. Desktop never locks.
- An Account screen offers "Sign out" (this device), "Sign out everywhere" and, on iPhone, "Lock now".
- `npm test`, `npm run test:db`, lint and typecheck all pass; the iPhone walkthrough passes over HTTPS.

### Key Discoveries:

- Email magic links open in Safari, whose storage is separate from an iPhone Home Screen web app, so the session would land in the wrong place — password (or typed code) sign-in avoids it (Progressier help article).
- WebAuthn platform authenticators give Face ID/Touch ID to web apps; on iOS the prompt falls back to the passcode when biometrics fail (passkeys.dev iOS reference). A user gesture is required to start the ceremony, so the lock screen needs a tap — it cannot prompt automatically on load.
- Supabase passkeys/WebAuthn MFA are beta/experimental in the JS client (Supabase changelog, May 2026) — not used here.
- WebAuthn credentials are bound to the relying-party domain: a credential registered on a tunnel or `*.workers.dev` URL does not work on a later custom domain.
- Cal Tracker `src/lib/session.ts`: re-proving ownership by signing in again as the current account mints a fresh token without ending the session — the pattern for the password fallback.

## What We're NOT Doing

- Any lock on desktop (Mac/PC) — iPhone/iPad only, by owner decision.
- Native-app biometrics (`expo-local-authentication`) — the native build is deferred (tech-stack.md); the native lock adapter is a no-op stub.
- Supabase passkey sign-in or WebAuthn MFA (beta); magic links; Google/OAuth sign-in.
- Server-side verification of the Face ID unlock — it is a device-local convenience lock on top of the session; RLS is the security boundary.
- Lockout/backoff after failed unlocks (Face ID/passcode attempts are rate-limited by iOS).
- Task tables, the offline write queue, or any feature UI beyond sign-in, lock and account screens (S-01+).
- Warning about unsynced offline captures on sign-out — added with S-01's offline queue.
- Access for the owner's AI tools (S-18), job heartbeat/backups (F-03), CI workflow and deploy (F-01).

## Implementation Approach

Backend first, then client, then the lock. Schema and auth settings live in versioned Supabase CLI migrations/config, mirroring Cal Tracker. The client keeps Cal Tracker's platform-split Supabase client and session hook. The lock is two layers: a pure policy module (when to lock — fully unit-tested) and a thin platform adapter (how to verify — WebAuthn on web, stub on native), composed in a small provider that slots into the root layout's existing "wait for loading, then swap one component" gate: no session → sign-in; session + locked → lock screen; otherwise → app.

## Critical Implementation Details

- **Timing & lifecycle**: lock decisions use the time the app was hidden (`AppState` change to `background`/`inactive`, which react-native-web maps to `visibilitychange`) compared with the time it becomes `active` again; the "away" threshold is strictly greater than 5 minutes (exactly 5:00 does not lock). A fresh page load counts as a fresh launch and locks whenever a credential is enrolled. iOS may also restore a Home Screen app from memory without a reload — that path must go through the same background→active check.
- **State sequencing**: on first sign-in on a lockable device, enrolment happens before the app renders; if the owner cancels enrolment, the app still opens (session stays) and offers enrolment again on the next launch rather than locking them out.
- **User experience spec**: the sign-in inputs must expose the email/username and current-password autocomplete hints so iCloud Keychain offers to fill and save the password inside the Home Screen app.

## Phase 1: Supabase Backend and Access Rules

### Overview

Initialise the Supabase project in the repo, lock down auth, add the first owner-only table and the database tests that guard every future table.

### Changes Required:

#### 1. Supabase project and auth config

**File**: `supabase/config.toml`, `package.json`

**Intent**: Add the Supabase CLI as a dev dependency and initialise the local project; disable sign-ups, keep email + password enabled, leave refresh tokens without an inactivity timeout so "sign in once per device" holds.

**Contract**: `[auth] enable_signup = false`; email provider enabled with sign-up off. Scripts: `db:start`, `db:reset`, `test:db` (wrapping `npx supabase start | db reset | test db`).

#### 2. `owner_settings` table with owner-only RLS

**File**: `supabase/migrations/<timestamp>_owner_settings.sql`

**Intent**: First protected table, needed by S-01 to compute "today" in the owner's time zone; establishes the RLS convention every later table follows.

**Contract**: `owner_settings(owner_id uuid primary key references auth.users on delete cascade, time_zone text not null default 'Europe/Warsaw', created_at timestamptz, updated_at timestamptz)`; RLS enabled; select/insert/update policies `owner_id = auth.uid()`; no delete policy; `updated_at` maintained by trigger.

#### 3. Local owner seed

**File**: `supabase/seed.sql`, `.env.local` (git-ignored), `.env.example`

**Intent**: Create the single owner user (plus their `owner_settings` row) in the local stack so sign-in and tests have a real uid; credentials for scripts live only in `.env.local`.

**Contract**: one `auth.users` row with a confirmed email; matching `owner_settings` row. `.env.example` documents `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` (public) and `KAIROS_OWNER_EMAIL`/`KAIROS_OWNER_PASSWORD` (local-only, never `EXPO_PUBLIC_`).

#### 4. Database tests

**File**: `supabase/tests/owner_access.test.sql`, `supabase/tests/rls_guard.test.sql`

**Intent**: Prove the owner-only rule and make it impossible to add an unprotected table later.

**Contract**: pgTAP tests run by `supabase test db`: (a) owner can select/update own `owner_settings` row; (b) a second authenticated uid sees 0 rows and cannot insert a row for the owner; (c) `anon` sees 0 rows; (d) every table in schema `public` has `rowsecurity = true`.

### Success Criteria:

#### Automated Verification:

- Local stack starts and migrations apply cleanly: `npm run db:reset`
- Database tests pass (owner allowed, other user and anon blocked, RLS on every public table): `npm run test:db`
- Sign-up is rejected by the local auth API: `curl -s -X POST "$EXPO_PUBLIC_SUPABASE_URL/auth/v1/signup" -H "apikey: $EXPO_PUBLIC_SUPABASE_ANON_KEY" -H "Content-Type: application/json" -d '{"email":"x@example.com","password":"Passw0rd!x"}'` returns an error stating sign-ups are disabled
- Typecheck and lint pass: `npx tsc --noEmit && npx expo lint`

#### Manual Verification:

- In local Studio, `owner_settings` shows RLS enabled with the three owner policies

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Sign-in and Session

### Overview

Connect the app to Supabase, let the owner sign in once per device, gate the app on the session, add sign-out, and set up the hosted project.

### Changes Required:

#### 1. Supabase clients

**File**: `src/lib/supabase.ts`, `src/lib/supabase.web.ts`, `package.json`

**Intent**: Port Cal Tracker's platform-split client (native: AsyncStorage + AppState-driven refresh; web: browser storage) with persisted, auto-refreshing sessions.

**Contract**: both export `supabase`; read `EXPO_PUBLIC_SUPABASE_URL` / `EXPO_PUBLIC_SUPABASE_ANON_KEY` and throw a clear error when missing; `detectSessionInUrl: false`. Dependencies installed with `npx expo install` (`@supabase/supabase-js`, `@react-native-async-storage/async-storage`, `react-native-url-polyfill`).

#### 2. Session module

**File**: `src/lib/session.ts`

**Intent**: Session state for the root gate and the auth actions the UI needs.

**Contract**: `useOwnerSession(): { session, loading }`; `signInOwner(email, password)`; `reproveOwner(password)` (re-sign-in as the current session's email without signing out — used by the lock fallback); `signOutThisDevice()` (`signOut({ scope: 'local' })`); `signOutEverywhere()` (`signOut({ scope: 'global' })`). Sign-out also clears the device unlock enrolment (Phase 3 hook point).

#### 3. Sign-in screen and root gate

**File**: `src/components/owner-sign-in.tsx`, `src/app/_layout.tsx`

**Intent**: Email + password form with Keychain-friendly autocomplete hints and a generic error message ("Email or password is incorrect"); the root layout renders a splash while loading, the sign-in screen without a session, and the app otherwise.

**Contract**: inputs use email/username and current-password autocomplete hints; submit disabled while pending; no sign-up link anywhere.

#### 4. Account screen

**File**: `src/app/account.tsx` (+ an entry point from the app shell)

**Intent**: Show the signed-in email; "Sign out" and "Sign out everywhere" (with a confirmation for the latter).

**Contract**: route `/account`; both actions return the app to the sign-in screen.

#### 5. Hosted project

**File**: `context/changes/owner-sign-in/setup.md` (operator notes), `.env` (public values only)

**Intent**: Create the hosted project in the EU (Frankfurt), link it, push migrations, disable sign-ups, create the owner user via the dashboard, and record the public URL/key in `.env` for builds.

**Contract**: `npx supabase link --project-ref <ref>`, `npx supabase db push`; sign-ups disabled in the hosted Auth settings; `.env` contains only `EXPO_PUBLIC_` values.

### Success Criteria:

#### Automated Verification:

- Typecheck and lint pass: `npx tsc --noEmit && npx expo lint`
- Database tests still pass: `npm run test:db`
- Web build succeeds with env set: `npx expo export -p web`

#### Manual Verification:

- On Mac (`npm run web` against the local stack): wrong password shows the generic error; correct password opens the app; reload keeps you signed in
- "Sign out" returns to sign-in; "Sign out everywhere" also signs out a second open browser on next token refresh/reload
- Hosted project: migrations applied, sign-ups disabled, owner user exists, sign-in against hosted works

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: iPhone Face ID Lock

### Overview

Add the device-local Face ID lock on iPhone/iPad: pure lock policy with unit tests, a WebAuthn adapter, enrolment after sign-in, a lock screen, the background rule, the password fallback and "Lock now".

### Changes Required:

#### 1. Test runner

**File**: `package.json`, `jest.config.js` (or `package.json` `jest` key)

**Intent**: Introduce Expo's recommended unit test setup as the project's test runner.

**Contract**: `npx expo install jest-expo jest @types/jest -- --save-dev`; preset `jest-expo`; script `test`.

#### 2. Lock policy

**File**: `src/lib/lock-policy.ts`, `src/lib/__tests__/lock-policy.test.ts`

**Intent**: Pure decisions so timing and platform rules are testable without a device.

**Contract**: `isLockableDevice(env)` — true for iPhone/iPad (including iPadOS reporting a Mac user agent with touch), false for desktop; `shouldLockOnLaunch({ lockable, enrolled })`; `shouldLockOnResume({ lockable, enrolled, hiddenAt, now })` with `LOCK_AFTER_MS = 5 * 60 * 1000` and a strict `>` comparison. Tests cover: 10 s away → unlocked; 4:59 → unlocked; exactly 5:00 → unlocked; 5:01 → locked; desktop never locks; not enrolled never locks; iPadOS-as-Mac detected as lockable.

#### 3. Device unlock adapter

**File**: `src/lib/device-unlock.web.ts`, `src/lib/device-unlock.ts` (native stub)

**Intent**: Register and verify a platform (Face ID) credential with WebAuthn; persist only the credential id and owner uid locally.

**Contract**: `isSupported()`, `enroll(ownerId, email)`, `verify()`, `clearEnrollment()`, `getEnrollment()`; enrolment record in local storage keyed to the owner uid (ignored if the session uid differs). Native stub reports unsupported. The registration and assertion must request a platform authenticator with required user verification:

```ts
// create(): authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' }
// get():    allowCredentials: [{ type: 'public-key', id: storedCredentialId }], userVerification: 'required'
// rp.id defaults to location.hostname — credentials are bound to this exact domain.
```

#### 4. Lock provider and screens

**File**: `src/components/lock-gate.tsx`, `src/components/lock-screen.tsx`, `src/components/enroll-unlock.tsx`, `src/app/_layout.tsx`, `src/app/account.tsx`

**Intent**: Compose policy + adapter: enrol right after first sign-in on a lockable device (skippable, re-offered next launch); lock on launch and on resume per policy; the lock screen shows an "Unlock with Face ID" button (user gesture), and on failure or missing credential offers "Use password" which calls `reproveOwner` and re-enrols. Account gains "Lock now" on lockable devices; sign-out clears enrolment.

**Contract**: root gate order: no session → sign-in; session + lockable + not enrolled → enrolment prompt (skippable); session + locked → lock screen; else app. `useLockGate(): { locked, lockNow }`.

### Success Criteria:

#### Automated Verification:

- Unit tests pass, including the 4:59 / 5:00 / 5:01 boundary and desktop/iPadOS detection cases: `npm test`
- Typecheck and lint pass: `npx tsc --noEmit && npx expo lint`
- Web build succeeds: `npx expo export -p web`

#### Manual Verification:

- On iPhone (HTTPS: F-01 preview URL or a Cloudflare quick tunnel), added to Home Screen: first sign-in prompts Face ID enrolment; force-quit and reopen → locked → tap → Face ID → app
- Switch to Mail for ~10 s and back → stays unlocked; leave for 6+ minutes → locked
- Cover the camera / fail Face ID → passcode fallback works; "Use password" re-proves and re-enrols without signing out
- "Lock now" locks immediately; on Mac the app never shows the lock screen

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Guardrails and Walkthrough

### Overview

Write the rules and setup notes later slices depend on, then run the end-to-end walkthrough.

### Changes Required:

#### 1. Agent guide

**File**: `AGENTS.md`

**Intent**: Record the owner-only RLS rule, the Supabase/test commands, and the "Face ID credential is bound to the domain" gotcha, staying within the 400-word budget (trim elsewhere if needed).

**Contract**: Hard rule: "Every table in `public` has RLS with `owner_id = auth.uid()` policies; `npm run test:db` fails otherwise." Commands: `npm test`, `npm run test:db`, `npm run db:reset`. Replace the "no test runner yet" line.

#### 2. Setup notes

**File**: `README.md` (Kairos section replacing template text where relevant), `context/changes/owner-sign-in/setup.md`

**Intent**: How to start the local stack, seed the owner, point the app at local vs hosted Supabase, and re-enrol Face ID after a domain change.

**Contract**: step list; no secrets.

### Success Criteria:

#### Automated Verification:

- All checks pass together: `npm test && npm run test:db && npx tsc --noEmit && npx expo lint`
- `AGENTS.md` body stays within 400 words: `sed '/^# Repository Guidelines/d' AGENTS.md | wc -w` ≤ 400
- No secret-bearing env vars are prefixed `EXPO_PUBLIC_`: `grep -E "EXPO_PUBLIC_.*(PASSWORD|SERVICE_ROLE|SECRET)" -r .env* src` returns nothing

#### Manual Verification:

- Full walkthrough against the hosted project on iPhone (Home Screen) and Mac: sign in, stay signed in after relaunch, lock rules, fallback, sign out everywhere ends the other device's session
- A second (temporary) Supabase account created by the admin cannot read the owner's `owner_settings` via the app's client (then delete the account)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful.

---

## Testing Strategy

### Unit Tests:

- `lock-policy`: launch rule; resume rule at 10 s, 4:59, 5:00, 5:01; desktop never locks; not enrolled never locks; iPhone, iPad, iPadOS-as-Mac detection.
- Enrolment record keyed to a different owner uid is ignored.

### Integration Tests:

- pgTAP: owner read/update own row; second uid and anon blocked (select and insert); RLS enabled on every `public` table.
- Auth API: sign-up rejected (curl check in Phase 1).

### Manual Testing Steps:

1. iPhone Home Screen app over HTTPS: sign in with Keychain autofill; enrol Face ID; force-quit and reopen → lock → Face ID.
2. 10-second app switch stays unlocked; 6-minute absence locks.
3. Failed Face ID → passcode; broken/missing credential → "Use password" re-enrols without sign-out.
4. Mac: sign in, reload, never locks; "Sign out everywhere" logs out the iPhone.

## Performance Considerations

None beyond keeping the root gate's loading splash short: the session read is local storage and must not wait on the network.

## Migration Notes

New project — no existing data. The hosted owner user is created once via the dashboard; its uid anchors every future `owner_id`. Changing the app's domain later (e.g. from `*.workers.dev` to a custom domain) requires re-enrolling Face ID via "Use password".

## References

- Roadmap item F-02: `context/foundation/roadmap.md`
- PRD Access Control and NFRs: `context/foundation/prd.md`
- Tech stack / infrastructure: `context/foundation/tech-stack.md`, `context/foundation/infrastructure.md`
- Similar implementation: `konporeba/personal-nutrition-tracker` — `src/lib/supabase.ts`, `src/lib/supabase.web.ts`, `src/lib/session.ts`, `context/archive/2026-07-30-pin-access-gate/plan-brief.md`, `context/archive/2026-07-20-synced-data-backbone/plan-brief.md`
- Research: https://intercom.help/progressier/en/articles/10433517-can-you-use-magic-links-in-a-pwa · https://webkit.org/?p=11312 · https://passkeys.dev/docs/reference/ios · https://supabase.com/changelog/46458-passkeys-for-supabase-auth-beta · https://developer.apple.com/forums/thread/815784

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Supabase Backend and Access Rules

#### Automated

- [x] 1.1 Local stack starts and migrations apply cleanly — c175539
- [x] 1.2 Database tests pass (owner allowed, other user and anon blocked, RLS on every public table) — c175539
- [x] 1.3 Sign-up is rejected by the local auth API — c175539
- [x] 1.4 Typecheck and lint pass — c175539

#### Manual

- [x] 1.5 Local Studio shows RLS enabled with the three owner policies — c175539

### Phase 2: Sign-in and Session

#### Automated

- [x] 2.1 Typecheck and lint pass — eeed167
- [x] 2.2 Database tests still pass — eeed167
- [x] 2.3 Web build succeeds with env set — eeed167

#### Manual

- [x] 2.4 Mac sign-in: generic error on wrong password, stays signed in after reload — eeed167
- [x] 2.5 Sign out and sign out everywhere behave as specified — eeed167
- [x] 2.6 Hosted project set up and sign-in against hosted works — eeed167

### Phase 3: iPhone Face ID Lock

#### Automated

- [x] 3.1 Unit tests pass, including lock-timing boundaries and device detection — 5f62df1
- [x] 3.2 Typecheck and lint pass — 5f62df1
- [x] 3.3 Web build succeeds — 5f62df1

#### Manual

- [x] 3.4 iPhone Home Screen: enrol Face ID, relaunch locks, Face ID unlocks — 5f62df1
- [x] 3.5 10-second switch stays unlocked; 6-minute absence locks — 5f62df1
- [x] 3.6 Passcode fallback and password re-enrolment work without sign-out — 5f62df1
- [x] 3.7 Lock now works; Mac never shows the lock screen — 5f62df1

### Phase 4: Guardrails and Walkthrough

#### Automated

- [x] 4.1 All checks pass together — e262f7d
- [x] 4.2 AGENTS.md body stays within 400 words — e262f7d
- [x] 4.3 No secret-bearing env vars are prefixed EXPO_PUBLIC_ — e262f7d

#### Manual

- [x] 4.4 Full hosted walkthrough on iPhone and Mac — e262f7d
- [x] 4.5 A second account cannot read the owner's settings — e262f7d
