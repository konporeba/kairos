# Kairos Home Screen Web App with CI/CD — Plan Brief

> Full plan: `context/changes/web-app-delivery-pipeline/plan.md`

## What & Why

Roadmap foundation F-01: every later slice must be verifiable on the owner's iPhone, so Kairos needs a real Home Screen app shell and a pipeline that checks, deploys and smoke-tests every merge. With a quality-first goal, the stale-cache blank-screen risk from the infrastructure pre-mortem is designed in here rather than patched later.

## Starting Point

The Expo template (demo tabs, logos, a reset script) with `web.output: "server"`, which can't be hosted statically, and a typecheck that fails on a fresh checkout. No hosting, CI or service worker. Cal Tracker already proved the Home Screen metas, manifest and cache/security headers on Netlify, without offline support.

## Desired End State

Kairos installs to the iPhone Home Screen with its own chosen identity, opens offline after one online launch, shows "New version available — Reload" when a deploy lands while it's open (and updates by itself on the next fresh launch), and shows "couldn't load — Retry" instead of a white screen. Every PR gets checks and a preview URL; every merge to `main` deploys to `workers.dev` and is smoke-tested against the commit.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Offline scope | App shell opens offline (service worker) | Settles caching and update rules once, here, as the roadmap requires; data offline comes with S-01. |
| Update behaviour | Banner "Reload" + automatic on next fresh launch | Never yanks a half-typed capture, never stuck on old code for long. |
| Domain | `kairos.<subdomain>.workers.dev` now | Free and instant; a later custom domain costs one Home Screen re-add and Face ID re-registration. |
| PR previews | Cloudflare preview per PR, URL commented, deleted on close | Check changes on the real phone before they reach the daily app. |
| Deploy verification | Build label in the app + CI smoke check on `version.json` | One glance proves the phone runs the newest code; broken deploys fail loudly. |
| Identity | Design exploration now: three directions, owner picks | Owner's choice over a placeholder; the winner becomes icons and theme tokens. |
| Load failure | Built-in "couldn't load — Retry" after ~8 s | Never a silent white screen (pre-mortem's main failure), without reload loops. |
| Output mode | `"single"` with `public/index.html` template | One page plus Cloudflare's navigation fallback suits a signed-in app with per-task routes. |
| Capture permissions | Camera and microphone allowed for the app | Dictation and photo capture need them, unlike Cal Tracker's headers. |

## Scope

**In scope:** identity exploration and assets; template removal; Kairos shell screen with build label; single output, HTML template with Home Screen metas and load fallback, manifest; fresh-checkout typecheck; `wrangler.jsonc`, `_headers`, first deploy, GitHub Actions (checks, deploy, smoke, PR previews); service worker, update banner, next-launch update.

**Out of scope:** custom domain; offline data and write queue (S-01); sign-in and lock (F-02); push notifications (S-10); native builds; auto cache-clearing on failure; GitHub branch protection; Workers Cache.

## Architecture / Approach

Expo exports a stamped single-page build to `dist/` (with `version.json` and a generated service worker); Cloudflare Workers serves it as static assets with a navigation fallback and `_headers` cache rules. GitHub Actions runs checks on every PR and `main`, deploys `main` with a pinned Wrangler and verifies the live `version.json`, and manages one preview per PR. In the browser, a production-only service worker precaches the whole build, serves navigations network-first, and waits for the banner or the next fresh launch to take over.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Identity exploration | Three directions, owner's pick as icons + theme tokens | Icon illegible at 60 px or broken by iOS's mask |
| 2. App shell and Home Screen install | Template gone, Kairos shell, HTML template, manifest, fallback, clean typecheck | Single-output template differences from Cal Tracker's `+html.tsx` |
| 3. Cloudflare deploy and CI/CD | Live `workers.dev` app, CI checks/deploy/smoke, PR previews | Secrets and preview commands; `_headers` copied into `dist/` |
| 4. Offline shell and update flow | Service worker, update banner, next-launch update | Stale cache / blank screen — the riskiest part, proven on the iPhone |

**Prerequisites:** Cloudflare account (with a `workers.dev` subdomain) and an API token; GitHub repo `konporeba/kairos` (exists); the owner's iPhone for manual checks.
**Estimated effort:** ~2–3 focused sessions across 4 phases (Phase 1 needs one owner decision).

## Open Risks & Assumptions

- Service-worker updates on iOS Home Screen apps can behave differently from desktop browsers; Phase 4's iPhone checks are the gate.
- Preview URLs are public; acceptable because builds contain no data or secrets.
- F-02 (`owner-sign-in`) also edits `src/app/_layout.tsx`; whichever lands second rebases.
- Workers' newer `wrangler preview` command is the documented PR path; if its output format differs at implementation time, fall back to `wrangler versions upload` version URLs for previews.

## Success Criteria (Summary)

- The owner adds Kairos to the iPhone Home Screen once and it opens offline, with its chosen identity.
- A deploy reaches the phone via a banner or the next fresh launch, never via a white screen.
- Every PR has a phone-checkable preview; every merge to `main` is deployed and verified automatically.
