---
project: kairos
researched_at: 2026-12-13
recommended_platform: Cloudflare Workers (static assets)
runner_up: Vercel
context_type: mvp
tech_stack:
  language: TypeScript
  framework: Expo SDK 58 + Expo Router (web export, single-page output)
  runtime: static web bundle on Cloudflare Workers; backend on Supabase (Postgres, Auth, Storage, Realtime, Edge Functions, scheduler); agent worker on the owner's Raspberry Pi
---

## Recommendation

**Deploy the Kairos web app on Cloudflare Workers with static assets.**

The web host only serves the Expo web bundle; data, auth, live updates, AI calls and scheduled jobs live in Supabase, and long agent work runs on the owner's Raspberry Pi (interview: external providers are fine; no confirmed need for persistent processes on the host). Cloudflare Workers passed all five agent-friendly criteria, serves static requests free and without limit, and is the platform the owner already deploys to (day-support centre app), which broke the tie with Vercel under a "prioritise DX" preference. Workers replaces "Cloudflare Pages" from the tech-stack hand-off: Cloudflare now steers new projects to Workers, and Pages receives no new features.

## Platform Comparison

Pass = 1, Partial = ½. Soft weights: DX over cost, Cloudflare familiarity, single region (Poland/EU), external data services.

| Platform | CLI-first | Managed/Serverless | Agent-readable docs | Stable deploy API | MCP / Integration | Total |
|---|---|---|---|---|---|---|
| Cloudflare Workers (static assets) | Pass | Pass | Pass | Pass | Pass | 5 |
| Vercel | Pass | Pass | Pass | Pass | Partial (MCP beta) | 4.5 |
| Netlify | Pass | Pass | Pass | Pass | Pass | 5 (penalised, see note) |
| EAS Hosting | Pass | Pass | Pass | Partial | Partial | 4 |
| Render | Pass | Pass | Partial | Pass | Partial | 4 |
| Railway | Pass | Pass | Partial | Pass | Partial | 4 |
| Fly.io | Pass | Pass | Pass | Pass | Partial | 4.5 (penalised, see note) |

- **Cloudflare Workers** — `wrangler deploy` / `wrangler rollback` (last 100 versions), single-page fallback via `not_found_handling`, `_headers`/`_redirects` supported, docs published as markdown and `llms.txt`, Cloudflare MCP servers available. Static asset requests free and unlimited unless Workers Cache is enabled.
- **Vercel** — equally smooth CLI and Git flow; Hobby plan is free for personal, non-commercial use but keeps runtime logs for 1 hour and pauses accounts that exceed included usage. MCP is beta.
- **Netlify** — strong on all criteria, but the Free plan's 300 monthly credits at 15 per production deploy allow about 20 production deploys before projects pause until the next cycle — a poor fit for auto-deploy on every merge.
- **EAS Hosting** — Expo's own hosting (itself on Cloudflare Workers); the only option that keeps Expo Router server output and API routes, but third-party sources conflict on which plans include the free allowance and say custom domains may need a paid plan.
- **Render / Railway / Fly.io** — container PaaS is overkill for a static bundle; Fly.io has no free tier for new organisations, Railway now requires a card for Hobby, Render's static hosting is free but adds nothing over Cloudflare here.

### Shortlisted Platforms

#### 1. Cloudflare Workers with static assets (Recommended)

Five passes, zero cost at single-user load, deterministic deploy and rollback from the CLI, and existing owner familiarity. Also offers Cron Triggers as a fallback scheduler if Supabase scheduling ever proves insufficient.

#### 2. Vercel

Same DX for static hosting; loses on 1-hour log retention and pause-on-overage in the free plan, and its MCP is still beta. A clean fallback if Cloudflare is blocked.

#### 3. EAS Hosting

Best Expo fit and the only path that keeps server output/API routes, but less certain pricing and custom-domain terms; revisit if server-side rendering or Expo API routes become necessary.

## Anti-Bias Cross-Check: Cloudflare Workers

### Devil's Advocate — Weaknesses

1. The scaffolded `app.json` sets `web.output: "server"`, which needs a server runtime; static hosting requires switching to single-page output. An agent following a Pages or EAS tutorial will produce a broken or misplaced deployment.
2. Offline caching plus the single-page fallback can serve a stale `index.html` that requests deleted hashed bundles after a deploy or rollback; the fallback answers those requests with HTML, so the app loads blank until the cache is cleared.
3. Operations span three systems — Cloudflare (web), Supabase (data, functions, scheduler), Raspberry Pi (agents) — with separate logs and secrets, so incidents need three places checked.
4. Expo Router API routes and server rendering are unavailable on static hosting; all server logic must live in Supabase Edge Functions.

### Pre-Mortem — How This Could Fail

Kairos launched as a Home Screen app on Workers. The first crack was a deploy that changed bundle hashes while the iPhone's offline cache still held the old page: Kairos opened to a white screen on a busy Monday, and a task captured offline that morning sat in a queue that never synced. Trust dropped and TickTick came back "just for today". Then the Supabase free project, barely touched during a two-week holiday, was paused, so the morning plan and reminders silently stopped and nobody noticed because nothing checked that scheduled jobs ran. When a bad migration later corrupted task data, there was no tested backup. The root causes were assumptions, not the platform: that offline caching was a late add-on rather than a correctness concern, that scheduled jobs run unless they error, and that a free backend tier is fine for the system holding every commitment the owner has. Each failure lived in a seam between host, device cache and backend.

### Unknown Unknowns

- Cloudflare Pages still works but is no longer where new features land; Workers static assets use a different config (`assets.directory`, `not_found_handling`), so Pages-era tutorials mislead.
- Enabling Workers Cache makes static asset requests billable at the standard request rate.
- Supabase Free pauses a project after about a week of inactivity and has tighter quotas (500 MB database, 1 GB storage); a daily-driver holding every task needs Pro (about $25/month) or independent backups.
- iOS Home Screen web apps receive push only after a permission request triggered by a tap; a "Don't Allow" is not re-prompted. Apple reversed its 2024 plan to drop Home Screen web apps in the EU (WebKit-based only); no post-2024 source re-confirmed EU push behaviour.
- Workers preview URLs on `workers.dev` are public by default; acceptable because the bundle holds no data or secrets, but nothing secret may ever be bundled.

## Operational Story

- **Preview deploys**: GitHub Actions uploads a new Worker version per pull request (`npx wrangler versions upload`) and comments its preview URL; preview URLs are public, which is acceptable because the bundle holds no secrets and all data sits behind Supabase Auth.
- **Secrets**: the web bundle carries only the Supabase project URL and publishable key (public by design; access enforced by row-level security). AI provider keys live as Supabase Edge Function secrets (`npx supabase secrets set`); the Cloudflare API token and Supabase access token live in GitHub Actions secrets; Pi credentials live in a `.env` file on the Pi, outside the repo. Rotate by setting the new value, redeploying, then revoking the old key.
- **Rollback**: `npx wrangler rollback <version-id>` restores a prior web version in seconds; database migrations do not roll back with it — fix forward with a new migration, and take a backup before any destructive migration.
- **Approval**: an agent may build, upload preview versions, read logs, and run local Supabase. A human approves production (by merging to `main`, which auto-deploys), destructive database migrations, secret rotation, and any Supabase plan or billing change.
- **Logs**: web deploys and versions via `npx wrangler deployments list` and the Actions run log; backend via Supabase function and Postgres logs (dashboard or Supabase MCP — verify tooling at setup); Pi agent via `journalctl` for its service. A daily heartbeat row written by every scheduled job makes silent scheduler failures visible.

## Risk Register

| Risk | Source | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Server output deployed to static host breaks the build | Devil's advocate / Research finding | H | M | Set `web.output` to `"single"` before the first deploy; record in AGENTS.md that Expo API routes are not used. |
| Stale cached page requests deleted bundles after deploy/rollback (blank app) | Devil's advocate / Pre-mortem | M | H | Network-first caching for `index.html`, cache-first only for hashed assets; versioned cache names; an in-app "update available — reload" prompt; test a deploy-then-reopen cycle on the iPhone. |
| Offline capture lost in a queue that never syncs | Pre-mortem | M | H | Persist the offline queue durably, show unsynced count in the UI, retry on reconnect and on app open; enforces the PRD "no task silently lost" guardrail. |
| Supabase free project pauses or runs out of quota | Unknown unknowns | M | H | Move to Supabase Pro once Kairos is the daily driver; until then keep daily usage and monitor quotas. |
| No tested backup of the backend that holds every task | Pre-mortem | M | H | Nightly `pg_dump` from the Pi to local storage plus a monthly restore test; Pro plan backups once upgraded. |
| Scheduled jobs (morning plan, reminders, weekly summary) silently stop | Pre-mortem | M | H | Each job writes a heartbeat; the app shows a warning when a heartbeat is late. |
| iOS push permission denied or unavailable | Unknown unknowns | L | M | Request permission only from an explicit in-app tap with explanation; in-app reminder list as fallback; re-verify EU push behaviour on the owner's iPhone in the first week. |
| Pages-era or EAS tutorials mislead agents | Unknown unknowns | M | L | AGENTS.md names Workers static assets and the `wrangler.jsonc` file as canonical. |
| Pi offline (power/internet) stops agent work | Research finding | M | M | Keep time-critical jobs on Supabase; Pi jobs are idempotent and catch up on restart. |
| Accidentally enabling Workers Cache creates billable requests | Unknown unknowns | L | L | Leave Workers Cache off; billing alert on the Cloudflare account. |

## Getting Started

1. In `app.json`, change `expo.web.output` from `"server"` to `"single"`, then build with `npx expo export -p web` (writes the bundle to `dist/`, already gitignored).
2. Install Wrangler locally: `npm install -D wrangler`, then `npx wrangler login`.
3. Add `wrangler.jsonc` with `name: "kairos"`, a current `compatibility_date`, and `assets: { "directory": "./dist", "not_found_handling": "single-page-application" }`; deploy with `npx wrangler deploy` and confirm the `workers.dev` URL opens on the iPhone and can be added to the Home Screen.
4. Create the Supabase project (EU region) and link it locally: `npx supabase init`, `npx supabase login`, `npx supabase link --project-ref <ref>`; keep AI keys as function secrets only.
5. Add a GitHub Actions workflow that runs lint + typecheck, exports the web bundle, uploads a preview version on pull requests and runs `npx wrangler deploy` on merge to `main` (CI/CD configuration itself is out of scope here).

## Out of Scope

The following were not evaluated in this research:
- Docker image configuration
- CI/CD pipeline setup
- Production-scale architecture (multi-region, HA, DR)
- Native iOS distribution (deferred per tech-stack.md)

## Sources

- Cloudflare Pages vs Workers (2026): https://dev.to/rickcogley/cloudflare-pages-vs-workers-in-2026-migration-guide-ka7, https://www.hesham.us/cloudflare-field-manual/cloudflare-pages-vs-workers-static-assets-start-new-on-workers
- Workers rollbacks: https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/ ; SPA routing: https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/
- Vercel Hobby plan: https://vercel.com/docs/plans/hobby
- Netlify credits: https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/
- EAS Hosting: https://expo.dev/blog/expo-announces-eas-hosting-service
- Supabase pricing (third-party, verify at supabase.com/pricing): https://uibakery.io/blog/supabase-pricing
- Render/Railway/Fly free tiers: https://flaviocopes.com/hosting-free-tiers/
- Expo PWA guide: https://docs.expo.dev/guides/progressive-web-apps/
- iOS web push: https://webkit.org/?p=13878 ; EU reversal: https://www.macrumors.com/2024/03/01/apple-walks-back-decision-to-disable-eu-web-apps/
