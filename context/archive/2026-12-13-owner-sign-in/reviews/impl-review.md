<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Owner-only Sign-in with iPhone Face ID Lock

- **Plan**: context/changes/owner-sign-in/plan.md
- **Scope**: All phases (4 of 4)
- **Date**: 2026-12-13
- **Verdict**: NEEDS ATTENTION → all 10 findings fixed in triage (2026-12-14)
- **Findings**: 0 critical, 6 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | WARNING |
| Safety & Quality | WARNING |
| Architecture | WARNING |
| Pattern Consistency | WARNING |
| Success Criteria | PASS |

Success criteria re-run on 2026-12-13: `db:reset` ok, `test:db` 10/10, local sign-up returns `signup_disabled`, `npm test` 16/16, typecheck ok, lint 0 problems, web export ok, AGENTS.md 398 words, no secret-bearing `EXPO_PUBLIC_` vars. All manual items are confirmed by the owner.

Approved deviations (not findings): `config.jsonc` instead of `config.toml`; ports 553xx; native session storage in expo-sqlite localStorage; tsconfig `types: ["jest"]`; sign-out-everywhere reports server failure; separate offline sign-in message.

## Findings

### F1 — The lock unmounts the whole app, so in-progress state is lost

- **Severity**: ⚠️ WARNING
- **Impact**: 🔬 HIGH — architectural stakes; think carefully before deciding
- **Dimension**: Architecture
- **Location**: src/components/lock-gate.tsx:118-131, src/app/_layout.tsx:49-51
- **Detail**: When the gate locks, `LockScreen` replaces `children`, so the whole `<Stack>` unmounts. This follows the plan's "swap one component" design. After a 5+ minute absence, all component state is gone: typed text, scroll position, navigation history, and pending saves (their late updates go to screens that no longer exist). Nothing holds a draft today, but S-01's quick capture will. A half-typed capture would then vanish after a lock, which breaks the PRD rule that a capture is never silently lost.
- **Fix A ⭐ Recommended**: Keep `children` mounted and show the lock as a full-screen layer on top. Hide the content underneath from view, touch and screen readers.
  - Strength: Fixes the problem for every future screen at once; navigation and drafts survive a lock.
  - Tradeoff: The content must be fully hidden from view, focus, touch and screen readers. The iOS app-switcher snapshot could show content if the layer renders late.
  - Confidence: MED — standard approach, but not yet tried with react-native-web focus handling.
  - Blind spot: How the iPhone Home Screen app snapshots when it goes to the background.
- **Fix B**: Keep the swap, and record a rule for S-01 that capture drafts must be saved to local storage as the owner types.
  - Strength: No change to the lock now; the draft also survives a crash or reload, which the offline queue needs anyway.
  - Tradeoff: Every future screen with transient state has to remember the rule, and navigation history is still lost.
  - Confidence: HIGH — narrow and testable.
  - Blind spot: Screens other than capture.
- **Decision**: FIXED (Fix A) — lock is an overlay; app stays mounted, hidden, untouchable and inert (web) underneath. iPhone and Mac re-check passed (2026-12-14).

### F2 — No way out when the Face ID credential goes stale

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/components/lock-screen.tsx:66-71, 83; src/app/account.tsx:71-82; src/lib/device-unlock.web.ts:110-114
- **Detail**: Nothing turns the lock off except signing out. `verify` cannot distinguish "credential deleted from this device" from "Face ID failed". In the re-enrolment step after a password unlock, `setUpAgain` ignores whether `enroll()` succeeded, and "Not now" keeps the old record. Example: the owner deletes the Kairos passkey in iOS Passwords. From then on, every launch and every resume locks, Face ID always fails, and the password is needed each time. The password fallback also needs network, so offline the owner can't get past the lock to see today's plan.
- **Fix**: After a password unlock, call `clearEnrollment()` before offering "Set up Face ID". Then "Not now" or a failed enrolment leaves the device unenrolled (the prompt returns on the next launch). Also add "Turn off Face ID lock" to Account.
  - Strength: The stale-credential loop becomes impossible; the owner keeps control.
  - Tradeoff: Two small UI additions.
  - Confidence: HIGH — narrow change to existing handlers.
  - Blind spot: Offline unlock when Face ID fails is still impossible. Face ID itself works offline, so this only affects the failure path.
- **Decision**: FIXED — password unlock clears the stale record before offering setup again; Account has "Turn off Face ID lock" (lock gate `turnOff`).

### F3 — The local seed could run against the hosted project

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/seed.sql:1-32, supabase/config.jsonc (`db.seed.enabled: true`)
- **Detail**: Only a comment says the seed is local-only. `npx supabase db reset --remote` (or `db push --include-seed`) against the hosted project would create `owner@kairos.local`, whose password is published in the repo, as a user who can sign in on production. `db reset --remote` would also wipe the hosted data.
- **Fix**: At the top of `seed.sql`, abort if `auth.users` already has any row (`do $$ begin if exists (select 1 from auth.users) then raise exception 'seed.sql is local-only'; end if; end $$;`). After a local reset the table is empty; the hosted project always has the owner. Also add "remote `db reset`" to the AGENTS.md list of operations that need human approval, if the word budget allows.
  - Strength: The seed refuses to run anywhere real, whatever command is used.
  - Tradeoff: One more statement in the seed.
  - Confidence: HIGH — local `db reset` always starts with an empty `auth.users`.
  - Blind spot: Doesn't stop a remote `db reset` from wiping hosted data; only human approval does.
- **Decision**: FIXED — seed.sql aborts if auth.users already has rows; verified it still seeds after local reset and refuses a second run.

### F4 — Rate limits are reported as a wrong password, and errors are matched by message text

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/session.ts:52-55; src/components/lock-screen.tsx:59
- **Detail**: Every auth error that isn't a network error becomes "Email or password is incorrect". That includes 429 rate limiting and 5xx server errors, so a rate-limited owner keeps retrying the right password. The lock screen also compares `result.message` to the literal message text copied from `session.ts`, so rewording that message silently breaks the lock screen's mapping.
- **Fix**: Return a `reason: 'credentials' | 'offline' | 'rate_limited' | 'server'` in `SignInResult`, map HTTP 429 to "Too many attempts — wait a minute", and let each screen choose its text by `reason`.
- **Decision**: FIXED — SignInResult carries `reason` (credentials/offline/rate_limited/server) with a 429 message; lock screen maps by reason.

### F5 — Docs describe the wrong steps for Face ID after a domain change

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: README.md:28, AGENTS.md:25, context/changes/owner-sign-in/setup.md:49-51
- **Detail**: The docs say that on a new domain, Face ID fails, you tap "Use password", and set it up again. The session and the enrolment both live in storage that is separate for each domain. A new domain therefore starts signed out: the owner signs in once and gets the "Turn on Face ID" prompt. The lock screen never appears. The plan's Migration Notes carry the same mistake.
- **Fix**: Reword to "a new domain starts signed out: sign in once and turn on Face ID again", in README, setup.md and AGENTS.md (keep it within 400 words).
- **Decision**: FIXED — README, setup.md and AGENTS.md now say a new domain starts signed out (sign in, turn Face ID on again); AGENTS.md 396 words.

### F6 — Lock behaviour that isn't recorded in the plan

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Scope Discipline
- **Location**: src/lib/session.ts:9-31, src/components/lock-gate.tsx:63, src/app/account.tsx:71
- **Detail**: Three behaviours differ from the plan, and only code comments record them:
  - **After a password sign-in:** Face ID isn't asked for, even with an older enrolment still stored. The plan says a fresh launch locks whenever Face ID is enrolled.
  - **"Lock now":** it shows only once Face ID is enrolled; the plan says on lockable devices.
  - **Unsupported browsers:** they never lock, for example over plain HTTP.
  All three are sensible.
- **Fix**: Record them as a short "Implementation notes" section in `change.md`, since the plan's phase blocks are read-only.
- **Decision**: FIXED — "Implementation notes" section added to change.md.

### F7 — Promise rejections in the session module are unhandled

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/session.ts:19-24, 69-73; src/app/account.tsx:39-43
- **Detail**: `getSession().then(...)` has no `.catch`, and it duplicates `INITIAL_SESSION` from `onAuthStateChange`. In `reproveOwner`, `getSession()` sits outside the try, so a rejection leaves the lock screen stuck on "Checking…". In Account, `handleSignOut` never resets `pending` if sign-out throws.
- **Fix**: Add `.catch` to the `getSession` call (or drop it in favour of `INITIAL_SESSION`), wrap `reproveOwner`'s session read in try, and use try/finally in Account's handlers.
- **Decision**: FIXED — getSession catch (falls back to sign-in), reproveOwner session read inside try, Account sign-out handlers reset pending and notify on error.

### F8 — The Face ID record survives when another device signs this one out

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/session.ts:77-105, src/components/lock-gate.tsx:12
- **Detail**: The Face ID record is cleared only when sign-out is triggered on this device. When "Sign out everywhere" runs on another device, this device just receives `SIGNED_OUT`, and the record stays in storage. It's harmless because the record is tied to the owner, but it contradicts the comment at lock-gate.tsx:12 and contributes to F2.
- **Fix**: Run the sign-out cleanups whenever `onAuthStateChange` reports `SIGNED_OUT`.
- **Decision**: FIXED — session.ts runs the sign-out cleanups on any SIGNED_OUT auth event.

### F9 — Buttons, inputs and the white button text are duplicated

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/components/owner-sign-in.tsx:95-146, src/components/lock-screen.tsx:153-160, src/app/account.tsx:57-106, src/components/action-button.tsx:42
- **Detail**: `OwnerSignIn` re-implements `ActionButton` and `GateScreen`. The input style is copied between the sign-in and lock screens. Account's option buttons use a different radius and lack `accessibilityState`. `'#FFFFFF'` is hardcoded twice, while every other colour comes from `Colors`.
- **Fix**: Use `GateScreen` and `ActionButton` in `OwnerSignIn`, extract `themed-text-input.tsx`, and add an `onAccent` colour.
- **Decision**: FIXED — OwnerSignIn uses GateScreen + ActionButton; new themed-text-input.tsx shared with the lock screen; `onAccent` theme colour replaces '#FFFFFF'; Account buttons have accessibilityState. (Account's card-style buttons keep their larger radius on purpose.)

### F10 — Gaps in the database tests

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/tests/owner_access.test.sql:71-79, supabase/tests/rls_guard.test.sql:6-8
- **Detail**: The plan's testing strategy lists anonymous inserts as blocked, but only anonymous reads are tested. The RLS guard checks tables only: a future view in `public`, which bypasses RLS unless it is `security_invoker`, would pass.
- **Fix**: Add an anon insert `throws_ok`, and extend the guard to fail on `public` views that are not `security_invoker`.
- **Decision**: FIXED — anon insert throws_ok added; RLS guard also fails on public views without security_invoker (and materialized views). test:db now 12/12.
