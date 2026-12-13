# Kairos Home Screen Web App with CI/CD to Cloudflare Workers — Implementation Plan

## Overview

Roadmap foundation F-01. Replace the Expo template with a Kairos app shell that installs on the owner's iPhone Home Screen, opens offline, updates safely, and never shows a silent white screen; then make every merge to `main` pass checks, deploy to Cloudflare Workers (`workers.dev`) and be smoke-tested, with a preview URL for every pull request. It starts with a short identity exploration so the Home Screen icon and palette are chosen, not placeholders. Unlocks the verification path "every slice is checked on the owner's iPhone Home Screen app", plus S-01 and S-24.

## Current State Analysis

- Template app: `src/app/_layout.tsx` (tabs), `src/app/index.tsx`, `src/app/explore.tsx`; demo components `animated-icon*`, `hint-row`, `web-badge`, `external-link`, `app-tabs*`; demo images in `assets/images/` (react/expo logos, tutorial, tab icons); `scripts/reset-project.js` with an `npm run reset-project` script that `AGENTS.md` warns against.
- `app.json` `web.output` is `"server"` — cannot be hosted as static files (`context/foundation/infrastructure.md`).
- `npx tsc --noEmit` fails on a fresh checkout: `src/constants/theme.ts` imports `@/global.css` and `animated-icon.web.tsx` imports a CSS module, whose types come from `expo-env.d.ts`, which only `npx expo start` generates (git-ignored).
- No hosting config, no CI, no service worker, no manifest.
- Cal Tracker (`konporeba/personal-nutrition-tracker`) proved the Home Screen shell: `src/app/+html.tsx` (standalone metas, `viewport-fit=cover`, no pinch-zoom, Apple metas, `apple-touch-icon`, pre-paint background, `noindex`), `public/manifest.json`, and `netlify.toml` headers (immutable caching for `/_expo/static/*` and `/assets/*`, must-revalidate for HTML and manifest, security headers). It used `output: "static"` on Netlify and had no service worker.

## Desired End State

- Kairos shows its own home screen (name, chosen identity, build version) instead of template demos; no demo files remain.
- Adding the deployed URL to the iPhone Home Screen gives a standalone app with the chosen icon, name "Kairos" and themed launch background.
- After one online launch, the app opens in airplane mode. When a new version deploys while the app is open, a "New version available — Reload" banner appears; ignoring it, the next fresh launch runs the new version. If the code fails to load, a "Kairos couldn't load — Retry" message appears instead of a white screen.
- A pull request runs lint, typecheck, tests (if present) and a web build, and gets a commented preview URL that is deleted on close. A push to `main` runs the same checks, deploys to `kairos.<subdomain>.workers.dev`, and a smoke check confirms the live site serves that commit's build.

### Key Discoveries:

- In `"single"` output Expo emits one `dist/index.html` and uses `public/index.html` as the HTML template; `+html.tsx` is documented for static/server rendering (Expo: publishing websites, static rendering). Kairos uses `public/index.html` for the Home Screen metas.
- Workers static assets add `Cache-Control: public, max-age=0, must-revalidate` by default; a `_headers` file in the assets directory overrides it per path (Cloudflare: Workers headers). The single-page fallback serves `index.html` only for navigation requests, so a missing JS chunk returns 404 rather than HTML.
  - **Correction (2026-12-13):** true only when the Worker has a script; static-only Workers return `index.html` for every miss. Fixed with a small 404 script — see `setup.md` → "Deviations from the plan".
- For per-PR URLs Cloudflare recommends `wrangler preview --name pr-<n> --json` (and `wrangler preview delete`) over aliased version URLs, which run against production (Cloudflare: Workers Previews automation examples).
- Cal Tracker's `Permissions-Policy` blocks the microphone; Kairos needs dictation and photo capture (FR-001, FR-005, FR-035), so camera and microphone must stay allowed for `self`.

## What We're NOT Doing

- A custom domain — `workers.dev` now; moving later means re-adding the Home Screen icon and re-registering Face ID once (F-02).
- Offline task data, offline write queue, or any data screens (S-01).
- Sign-in, Account screen, lock (F-02 `owner-sign-in`).
- Push notifications (S-10), background sync, or native builds/EAS.
- Automatic cache clearing or auto-reload on load failure (rejected: reload loops offline).
- Branch-protection rules on GitHub (may need a paid plan for private repos); the deploy job itself only runs after checks pass.
- Workers Cache (would make static requests billable — `infrastructure.md`).

## Implementation Approach

Identity first (it feeds icons and theme), then the app shell built and checked locally, then deployment and CI so every later step is verified on the real iPhone, and finally the service worker and update flow — the riskiest part — tested against real deploys and previews.

## Critical Implementation Details

- **Timing & lifecycle**: the new service worker must not take over a page that is already running (no automatic skip-waiting on install). It activates when the owner taps "Reload" on the banner (message the waiting worker to skip waiting, reload on `controllerchange`), or on the next fresh launch: on startup, before any user input, if a worker is already waiting, activate it and reload once. Guard that reload so it can happen at most once per launch.
- **State sequencing**: the precache must contain every fingerprinted bundle of the version being cached, not just the entry file, so an old open session that lazily loads a chunk after a deploy still finds it locally (Cloudflare no longer serves the old files). Navigation requests are network-first with the cached `index.html` as the offline fallback; `version.json` and Supabase traffic are never cached.
- **Debug & observability**: the build stamps `EXPO_PUBLIC_BUILD_SHA` and `EXPO_PUBLIC_BUILD_TIME` into the bundle and writes the same values to `dist/version.json`; the in-app version label and the CI smoke check both read them, which is how "this phone runs the newest code" is verified.
- **Fresh-checkout typecheck**: CI never runs `expo start`, so CSS/asset type declarations must come from a committed declaration file rather than `expo-env.d.ts`.

## Phase 1: Identity Exploration

### Overview

Produce three distinct icon and colour directions for "Kairos" (the right moment), let the owner choose one, and turn the choice into app assets and theme tokens.

### Changes Required:

#### 1. Direction board

**File**: `design/identity/directions.html`, `design/identity/<direction>/icon.svg`

**Intent**: One self-contained comparison page showing three directions side by side — each with the icon at Home Screen size on an iOS-like wallpaper, the app's dark and light background, accent colour, and a mock "Today" header — so the owner can pick by looking, not by imagining.

**Contract**: three directions with clearly different ideas (e.g. monogram, moment/clock arc, abstract mark); each defines `background`, `surface`, `text`, `accent` for dark and light, plus an SVG icon designed to survive iOS's rounded-square mask and black compositing (opaque background, no fine detail at 60 px).

#### 2. Chosen identity as assets and tokens

**File**: `assets/images/icon.png`, `public/icon-180.png`, `public/icon-512.png`, `public/icon-maskable-512.png`, `public/favicon.png`, `assets/images/splash-icon.png`, `src/constants/theme.ts`, `design/identity/README.md`

**Intent**: Export the chosen SVG to the sizes the Home Screen, manifest, favicon and splash need, and set the theme palette from the direction's tokens; record which direction won and why.

**Contract**: Apple touch icon 180×180 opaque; manifest icons 512 (`any`) and 512 maskable with safe-zone padding; `theme.ts` dark/light `background`, `text`, plus `accent`; the directions not chosen stay in `design/identity/` for reference.

### Success Criteria:

#### Automated Verification:

- All icon files exist at the stated pixel sizes: `sips -g pixelWidth -g pixelHeight public/icon-180.png public/icon-512.png public/icon-maskable-512.png`
- Typecheck and lint pass: `npx tsc --noEmit && npx expo lint`

#### Manual Verification:

- Owner reviews `design/identity/directions.html` and picks a direction
- The chosen icon reads clearly at Home Screen size on both a light and a dark wallpaper

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: App Shell and Home Screen Install

### Overview

Remove the template, switch to single-page output, and give Kairos its own shell and Home Screen metadata, building cleanly from a fresh checkout.

### Changes Required:

#### 1. Remove the template

**File**: `src/app/explore.tsx`, `src/components/{animated-icon*,hint-row,web-badge,external-link,app-tabs*}.tsx`, demo files in `assets/images/`, `scripts/reset-project.js`, `package.json`, `AGENTS.md`

**Intent**: Delete demo screens, components, images and the reset script; remove the `reset-project` script and the `AGENTS.md` line warning about it.

**Contract**: no file references a deleted module; `assets/images/` keeps only Kairos identity files.

#### 2. Kairos shell screen

**File**: `src/app/_layout.tsx`, `src/app/index.tsx`, `src/components/build-version.tsx`

**Intent**: A minimal stack layout and a home screen showing "Kairos", an empty-state line for Today, and a small build label (short commit + build date, or "dev" locally) in the theme's colours, safe-area aware.

**Contract**: `build-version.tsx` reads `EXPO_PUBLIC_BUILD_SHA` / `EXPO_PUBLIC_BUILD_TIME`; no tabs yet (later slices add navigation); keeps `ThemedText`/`ThemedView`.

#### 3. Single-page output and HTML template

**File**: `app.json`, `public/index.html`, `public/manifest.json`

**Intent**: Switch `web.output` to `"single"`; port Cal Tracker's Home Screen metas into the HTML template; add the manifest; add the load-failure fallback.

**Contract**: `index.html` keeps Expo's root element and script placeholder, and adds: `viewport-fit=cover` viewport without pinch-zoom, `manifest` link, `theme-color`, `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, `apple-mobile-web-app-title` "Kairos", `apple-touch-icon` → `/icon-180.png`, `robots noindex`, pre-paint background colour from the chosen theme. Fallback: a hidden "Kairos couldn't load — Retry" block that inline script reveals if the app hasn't signalled mount within ~8 s (Retry = reload); the app sets the mount signal from the root layout. Manifest: `name`/`short_name` "Kairos", `start_url` and `scope` "/", `display` "standalone", portrait, colours from the theme, the two 512 icons.

#### 4. Fresh-checkout types and build stamping

**File**: `src/types/assets.d.ts`, `package.json`, `scripts/write-version.mjs`

**Intent**: Typecheck without `expo-env.d.ts`; produce a stamped web build with a `version.json`.

**Contract**: declarations for `*.css` and `*.module.css`; scripts `typecheck` (`tsc --noEmit`) and `build:web` (exports with `EXPO_PUBLIC_BUILD_SHA`/`EXPO_PUBLIC_BUILD_TIME`, then writes `dist/version.json` `{ "sha", "time" }`).

### Success Criteria:

#### Automated Verification:

- Typecheck passes from a clean checkout (no `expo-env.d.ts`): `rm -f expo-env.d.ts && npm run typecheck`
- Lint passes: `npx expo lint`
- Web build succeeds and is single-page: `npm run build:web && test -f dist/index.html && test -f dist/version.json && test -f dist/manifest.json`
- No template leftovers: `! grep -rE "reset-project|explore|animated-icon|react-logo" src package.json AGENTS.md`

#### Manual Verification:

- `npm run web` on Mac shows the Kairos home screen with the build label "dev" and the chosen colours
- Serving `dist/` locally and blocking the JS bundle (or killing the server after load) shows the "couldn't load — Retry" message within ~8 s

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Cloudflare Deploy and CI/CD

### Overview

Deploy the shell to Cloudflare Workers, then automate checks, deploys, smoke checks and per-PR previews.

### Changes Required:

#### 1. Worker configuration and headers

**File**: `wrangler.jsonc`, `public/_headers`, `package.json`

**Intent**: Serve `dist/` as static assets with a single-page fallback and Cal Tracker's cache and security headers; pin Wrangler as a dev dependency.

**Contract**: `name: "kairos"`, current `compatibility_date`, `assets: { directory: "./dist", not_found_handling: "single-page-application" }`, `workers_dev: true`, `preview_urls: true`. `_headers`: `/_expo/static/*` and `/assets/*` immutable for a year; `/`, `/index.html`, `/manifest.json`, `/sw.js`, `/version.json` `max-age=0, must-revalidate`; all paths `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: geolocation=()` (camera and microphone allowed), `X-Robots-Tag: noindex, nofollow`. Scripts `deploy` (`wrangler deploy`).

#### 2. First deploy

**File**: `context/changes/web-app-delivery-pipeline/setup.md`

**Intent**: Log in, deploy once by hand, record the `workers.dev` URL, and create the CI credentials.

**Contract**: `npx wrangler login`, `npm run build:web && npm run deploy`; a Cloudflare API token scoped to Workers edit for this account, stored with the account id as GitHub secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` (`gh secret set`).

#### 3. CI workflow

**File**: `.github/workflows/ci.yml`

**Intent**: One workflow: checks on every PR and push to `main`; deploy + smoke on `main`; preview create/update on PR open/sync and delete on close.

**Contract**: Node 22, `npm ci`; job `checks`: `npx expo lint`, `npm run typecheck`, `npm test --if-present`, `npm run build:web` (artifact `dist`). Job `deploy` (push to `main`, needs `checks`): `npm run deploy`, then smoke check — fetch `https://kairos.<subdomain>.workers.dev/version.json` until `sha` equals `${{ github.sha }}` (short retry window) and confirm `/` returns HTML containing the manifest link; fail the job otherwise. Job `preview` (PRs, needs `checks`): `npx wrangler preview --name pr-<number> --json`, post or update one PR comment with the URL. Job `preview-cleanup` (PR closed): `npx wrangler preview delete`. Concurrency group per ref; `permissions: contents: read, pull-requests: write`.

### Success Criteria:

#### Automated Verification:

- Local deploy succeeds and the live version matches: `npm run build:web && npm run deploy && curl -fsS https://kairos.<subdomain>.workers.dev/version.json`
- Headers are applied: `curl -sI https://kairos.<subdomain>.workers.dev/ | grep -i "must-revalidate"` and an `/_expo/static/` file returns `immutable`
- A deep link falls back to the app: `curl -fsS https://kairos.<subdomain>.workers.dev/some/route | grep -q manifest`
- CI is green on a test PR (checks + preview comment) and on the merge to `main` (checks + deploy + smoke)

#### Manual Verification:

- iPhone: open the `workers.dev` URL in Safari, Share → Add to Home Screen; the icon, name and launch background are correct and it opens standalone (no Safari bars)
- The PR preview URL opens on the iPhone and shows that PR's build label; closing the PR removes the preview

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Offline Shell and Update Flow

### Overview

Add the service worker, the update banner and the update-on-next-launch rule, and prove them on the iPhone against real deploys.

### Changes Required:

#### 1. Service worker generation

**File**: `scripts/build-sw.mjs` (or Workbox config), `package.json`

**Intent**: After export, generate `dist/sw.js` that precaches the whole web build and serves navigations network-first with the cached `index.html` as the offline fallback.

**Contract**: precache every file under `dist/` except `version.json`, `_headers` and source maps; cache names include the build sha; old caches deleted on activate; no automatic skip-waiting; responds to a `SKIP_WAITING` message; never caches cross-origin requests (Supabase). `build:web` runs it after export.

#### 2. Registration, banner and next-launch rule

**File**: `src/lib/service-worker.web.ts`, `src/lib/service-worker.ts` (no-op), `src/components/update-banner.tsx`, `src/app/_layout.tsx`

**Intent**: Register the worker only in production web builds; show the banner when a new worker is waiting; apply a waiting worker automatically once at fresh launch before any interaction.

**Contract**: `registerServiceWorker(): { onUpdateReady(cb) , applyUpdate() }`; banner text "New version available — Reload"; `applyUpdate` posts `SKIP_WAITING` and reloads on `controllerchange`; launch rule guarded to one reload per launch; dev server never registers the worker.

### Success Criteria:

#### Automated Verification:

- Build emits a service worker whose precache includes every fingerprinted bundle: `npm run build:web && node -e "<check that every file in dist/_expo/static/js appears in dist/sw.js>"`
- Typecheck and lint pass: `npm run typecheck && npx expo lint`
- CI green on the PR and on `main` (deploy + smoke)

#### Manual Verification:

- iPhone Home Screen app: launch once online, force-quit, enable airplane mode, relaunch → Kairos opens and shows its home screen
- With the app open on the iPhone, merge a trivial change → the banner appears; "Reload" shows the new build label
- Repeat but ignore the banner, force-quit and relaunch → the new build label appears without tapping anything
- Fresh install in a private Safari tab while offline → the "couldn't load — Retry" message appears instead of a white screen

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful.

---

## Testing Strategy

### Unit Tests:

- None required in this change (no test runner yet; F-02 introduces jest-expo). If F-02 lands first, add unit tests for the next-launch rule's one-reload guard.

### Integration Tests:

- CI smoke check against the live deploy (`version.json` sha, HTML + manifest link).
- Build check that the service-worker precache covers every fingerprinted bundle.

### Manual Testing Steps:

1. Add to Home Screen from the `workers.dev` URL; verify icon, name, standalone launch.
2. Airplane-mode relaunch opens the shell.
3. Deploy while the app is open → banner → Reload → new build label.
4. Ignore the banner → force-quit → relaunch → new build label.
5. Offline first visit → "couldn't load — Retry" instead of white.
6. PR preview opens on the phone with that PR's build label; disappears after close.

## Performance Considerations

The precache is the entire web build (a few MB at most at this stage); acceptable for a single-user app and it makes repeat launches instant. Re-check the precache size when heavy assets arrive.

## Migration Notes

None for data. Switching later from `workers.dev` to a custom domain requires re-adding the Home Screen icon and re-registering Face ID (F-02).

## References

- Roadmap F-01: `context/foundation/roadmap.md`; infrastructure decision: `context/foundation/infrastructure.md`
- Similar implementation: `konporeba/personal-nutrition-tracker` — `src/app/+html.tsx`, `public/manifest.json`, `netlify.toml`
- Expo publishing websites / single output: https://docs.expo.dev/guides/publishing-websites/ ; static rendering: https://docs.expo.dev/router/web/static-rendering/ ; PWA guide: https://docs.expo.dev/guides/progressive-web-apps/
- Cloudflare Workers headers: https://developers.cloudflare.com/workers/static-assets/headers/ ; SPA routing: https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/ ; Previews automation: https://developers.cloudflare.com/workers/previews/automation-examples/

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Identity Exploration

#### Automated

- [x] 1.1 All icon files exist at the stated pixel sizes — 3e3f170
- [x] 1.2 Typecheck and lint pass — 3e3f170

#### Manual

- [x] 1.3 Owner picks a direction from the comparison page — 3e3f170
- [x] 1.4 Chosen icon reads clearly on light and dark wallpapers — 3e3f170

### Phase 2: App Shell and Home Screen Install

#### Automated

- [x] 2.1 Typecheck passes from a clean checkout — 761f952
- [x] 2.2 Lint passes — 761f952
- [x] 2.3 Web build succeeds and is single-page — 761f952
- [x] 2.4 No template leftovers — 761f952

#### Manual

- [x] 2.5 Kairos home screen with build label and chosen colours on Mac — 761f952
- [x] 2.6 Load failure shows the Retry message — 761f952

### Phase 3: Cloudflare Deploy and CI/CD

#### Automated

- [x] 3.1 Local deploy succeeds and the live version matches — 365f1ee
- [x] 3.2 Headers are applied — 365f1ee
- [x] 3.3 A deep link falls back to the app — 365f1ee
- [x] 3.4 CI green on a test PR and on the merge to main — 365f1ee

#### Manual

- [x] 3.5 iPhone Add to Home Screen shows correct icon, name and standalone launch — 365f1ee
- [x] 3.6 PR preview opens on iPhone and is removed on close — 365f1ee

### Phase 4: Offline Shell and Update Flow

#### Automated

- [x] 4.1 Service worker precache includes every fingerprinted bundle — 3bffcad
- [x] 4.2 Typecheck and lint pass — 3bffcad
- [x] 4.3 CI green on the PR and on main — 3bffcad

#### Manual

- [x] 4.4 Airplane-mode relaunch opens the shell — 3bffcad
- [x] 4.5 Deploy while open shows the banner; Reload shows the new build — 3bffcad
- [x] 4.6 Ignored banner: next fresh launch runs the new build — ef224c8
- [x] 4.7 Offline first visit shows the Retry message — ef224c8
