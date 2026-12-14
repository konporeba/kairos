<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Kairos Home Screen Web App with CI/CD to Cloudflare Workers

- **Plan**: context/changes/web-app-delivery-pipeline/plan.md
- **Scope**: All phases (4 of 4)
- **Date**: 2026-12-13
- **Verdict**: REJECTED (one critical finding; its fix is small)
- **Findings**: 1 critical, 5 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | FAIL |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated criteria re-run on `85b314d`: build, precache covers all 6 fingerprinted bundles, typecheck, lint, single-page output, icon sizes, live `must-revalidate` header and deep-link fallback all pass. All 26 Progress rows are `[x]`; every manual row was confirmed by the owner in the session.

## Findings

### F1 — Offline launch serves a redirected index.html

- **Severity**: ❌ CRITICAL
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: scripts/build-sw.mjs (precache list; `fromCache('/index.html')` in `navigate()`)
- **Detail**: Workers' default `html_handling: auto-trailing-slash` answers `/index.html` with `307 → /` (verified live). `cache.addAll` follows it, so the cached shell is a redirected response. Per the Fetch spec, a redirected response cannot answer a navigation (Chrome rejects it with a network error). The iPhone passed check 4.4, so WebKit is lenient today, but offline launch on the Mac in Chrome, and on any future stricter WebKit, fails — the core offline guarantee.
- **Fix**: Precache `/` instead of `/index.html` (keep `/index.html` out of the list) and fall back to `fromCache('/')` in `navigate()`; re-run the airplane-mode check.
- **Decision**: FIXED

### F2 — A sessionStorage error stops the whole update flow

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/service-worker.web.ts:69-70
- **Detail**: `sessionStorage.getItem/setItem` can throw (storage blocked, older Safari private mode). At launch the throw lands in `start()`'s catch before the `updatefound`, visibility and interval listeners are attached, so the page never offers an update that session.
- **Fix**: Wrap the get/set in a try/catch helper; when storage is unavailable, skip the launch reload and show the banner instead (`markReady`).
- **Decision**: FIXED

### F3 — An update found during start-up is missed

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/service-worker.web.ts:79-89
- **Detail**: The `updatefound` listener is attached only after `register()` resolves and after the up-to-1 s `askVersion` of a waiting worker. A worker that starts installing in that window (or is already `registration.installing`) never gets a `statechange` listener, and later `update()` calls find identical bytes, so no banner appears that session. The next launch's waiting-worker rule recovers it.
- **Fix**: Attach `updatefound` right after `register()`, also track `registration.installing` if present, and evaluate the waiting worker after that.
- **Decision**: FIXED

### F4 — Activating a new version breaks other open copies of the old one

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: scripts/build-sw.mjs (activate: deletes other `kairos-*` caches); src/lib/service-worker.web.ts (controllerchange)
- **Detail**: When one client activates the new worker (Reload, or the launch rule), every other open client of the old build is switched to the new controller and its old cache is deleted, but only the client that asked reloads. If, say, a Safari tab is open alongside the Home Screen app, its next lazily loaded route chunk is gone from both cache and Cloudflare (now a 404), so that screen fails to load. Single-user, so rare, but exactly the "stale page after deploy" failure the plan targets.
- **Fix A ⭐ Recommended**: Reload on `controllerchange` whenever the page already had a controller and the new worker's version differs from the running build.
  - Strength: Every old client moves to the new build together; reuses the existing `GET_VERSION` message; no extra storage.
  - Tradeoff: A background tab reloads itself when another copy updates (no data to lose yet; revisit once offline capture exists in S-01).
  - Confidence: MED — logic is small, but the multi-client path is hard to test on the iPhone.
  - Blind spot: Behaviour of bfcache-restored pages on iOS not verified.
- **Fix B**: Keep the previous version's cache for one generation (delete only caches older than the previous one).
  - Strength: Old clients keep working without reloading.
  - Tradeoff: Twice the storage, and the worker must remember which cache was previous.
  - Confidence: MED — standard pattern, more moving parts.
  - Blind spot: Two versions back still breaks.
- **Decision**: FIXED (Fix A)

### F5 — Workflow-wide PR write permission

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: .github/workflows/ci.yml:13-15
- **Detail**: `pull-requests: write` is granted to every job, including `checks`, which runs `npm ci` and the build on PR code. Only `preview` posts comments. (Secrets stay safe: the trigger is `pull_request`, not `pull_request_target`, and all `${{ }}` values pass through `env:`.)
- **Fix**: Top-level `permissions: contents: read`; add `pull-requests: write` only on the `preview` job.
- **Decision**: FIXED

### F6 — Plan still states a disproven fact; several deviations recorded only in commits

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: plan.md "Key Discoveries"; setup.md
- **Detail**: plan.md still says the single-page fallback serves `index.html` only to navigation requests (true only when the Worker has a script). The correction lives only in setup.md. The `previews` block, the `BUILD_SHA` override, the concurrency fix, the `GET_VERSION` silent activation and the 5 s navigation timeout are documented only in commit messages or code. Also, Phase 3's core files landed inside `c175539 feat(owner-sign-in)` (its message says so) — history, not fixable.
- **Fix**: Add a short "Deviations" section to setup.md listing all six, and a one-line note under the plan's Key Discoveries pointing to it.
- **Decision**: FIXED

### F7 — Every deploy re-downloads the whole precache

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: scripts/build-sw.mjs (install: `cache: 'reload'`)
- **Detail**: `cache: 'reload'` bypasses the HTTP cache even for immutable fingerprinted files, so each deploy refetches all 31 files over cellular, and one failed fetch aborts the install (retried on the next check). Small today; grows with fonts and images.
- **Fix**: Use `'reload'` only for unhashed files (`/`, `/manifest.json`, icons, favicon); let hashed `/_expo/static/*` and `/assets/*` come from the HTTP cache.
- **Decision**: FIXED

### F8 — Preview comment lookup breaks across pages

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: .github/workflows/ci.yml (Comment preview URL step)
- **Detail**: With `--paginate --jq`, the filter runs per page, so marker comments on two pages give two ids and a broken PATCH URL; it also matches any author's comment.
- **Fix**: `gh api --paginate ... | jq -s` over all pages, filter by `github-actions[bot]` plus the marker, take the first id.
- **Decision**: FIXED

### F9 — No Content-Security-Policy

- **Severity**: 💡 OBSERVATION
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: public/_headers
- **Detail**: No CSP, so an injected script could read the Supabase session once sign-in lands. (HSTS is not needed: the `.dev` TLD is HSTS-preloaded.) A useful CSP needs the Supabase project URL in `connect-src` and must allow the inline fallback script in `index.html`.
- **Fix**: Add the CSP as part of F-02 `owner-sign-in`, when the Supabase origin is known and session storage arrives; test it against the Expo bundle.
- **Decision**: DEFERRED to owner-sign-in (F-02) — follow-ups/review-fixes.md

### F10 — Small leftovers

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: .github/workflows/ci.yml:43; public/index.html:5; app.json `ios.icon`; src/lib/service-worker.web.ts (askVersion)
- **Detail**: The ci.yml comment still says build-web stamps `GITHUB_SHA`; `index.html` uses React-style `httpEquiv` (ignored by HTML); `app.json` `ios.icon` still points at the template's `assets/expo.icon` (native build only, deferred); the 1 s `askVersion` timeout can cause one unneeded launch reload on a slow cold start. The banner shows "New version available" with a separate "Reload" button rather than one string — intent kept.
- **Fix**: Update the comment, use `http-equiv`, point `ios.icon` at the Kairos icon, raise the timeout to 3 s.
- **Decision**: FIXED
