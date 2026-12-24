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
3. Operations span three systems — Cloudflare (web), Supabase (data, functions, scheduler), Raspberry Pi (agents) — with separate logs and secrets, so incidents need three places checked. Since S-12 a fourth, Wispr Flow, supplies meeting notes: its sign-in can expire, which shows as a failed `meeting-notes` job and "Sign-in expired" on Account. Since S-18 the owner's AI tools reach Kairos through the `kairos-mcp` edge function, signed in by Supabase Auth's OAuth 2.1 server. Since S-17 the in-app chat runs in the `task-chat` edge function.
4. Expo Router API routes and server rendering are unavailable on static hosting; all server logic must live in Supabase Edge Functions.

### Pre-Mortem — How This Could Fail

Kairos launched as a Home Screen app on Workers. The first crack was a deploy that changed bundle hashes while the iPhone's offline cache still held the old page: Kairos opened to a white screen on a busy Monday, and a task captured offline that morning sat in a queue that never synced. Trust dropped and TickTick came back "just for today". Then the Supabase free project, barely touched during a two-week holiday, was paused, so the morning plan and reminders silently stopped and nobody noticed because nothing checked that scheduled jobs ran. When a bad migration later corrupted task data, there was no tested backup. The root causes were assumptions, not the platform: that offline caching was a late add-on rather than a correctness concern, that scheduled jobs run unless they error, and that a free backend tier is fine for the system holding every commitment the owner has. Each failure lived in a seam between host, device cache and backend.

### Unknown Unknowns

- Cloudflare Pages still works but is no longer where new features land; Workers static assets use a different config (`assets.directory`, `not_found_handling`), so Pages-era tutorials mislead.
- Enabling Workers Cache makes static asset requests billable at the standard request rate.
- Supabase Free pauses a project after about a week of inactivity and has tighter quotas (500 MB database, 1 GB storage). The owner chose to stay on Free (2026-12-15); see [Supabase plan: Free](#supabase-plan-free-owner-decision) for how Kairos fits within it.
- iOS Home Screen web apps receive push only after a permission request triggered by a tap; a "Don't Allow" is not re-prompted. Apple reversed its 2024 plan to drop Home Screen web apps in the EU (WebKit-based only); no post-2024 source re-confirmed EU push behaviour.
- Workers preview URLs on `workers.dev` are public by default; acceptable because the bundle holds no data or secrets, but nothing secret may ever be bundled.

## Operational Story

- **Preview deploys**: GitHub Actions uploads a new Worker version per pull request (`npx wrangler versions upload`) and comments its preview URL; preview URLs are public, which is acceptable because the bundle holds no secrets and all data sits behind Supabase Auth.
- **Secrets**: the web bundle carries only the Supabase project URL and publishable key (public by design; access enforced by row-level security). AI provider keys live as Supabase Edge Function secrets (`npx supabase secrets set`), as does `KAIROS_APP_ORIGINS` (the app origins a Wispr Flow sign-in may return to, S-12); Wispr Flow OAuth tokens are not secrets anyone sets: the owner's in-app sign-in stores them in the database's `integrations` schema, out of the API's reach; the Cloudflare API token and Supabase access token live in GitHub Actions secrets; Pi credentials live in a `.env` file on the Pi, outside the repo. Rotate by setting the new value, redeploying, then revoking the old key.
- **AI tools (S-18)**: MCP clients connect to `https://<project>.supabase.co/functions/v1/kairos-mcp` (Streamable HTTP). Supabase Auth's OAuth 2.1 server (Authentication → OAuth Server: enabled, dynamic client registration, authorization path `/oauth/consent`) signs them in on the app's consent screen; tokens are ES256 (the project's signing key). The consent link is built from the hosted project's Site URL (Authentication → URL Configuration), so it must be the app's production origin, `https://kairos.konporeba.workers.dev`, with `https://kairos.konporeba.workers.dev/**` under Redirect URLs; Supabase's default `http://localhost:3000` sends the sign-in to a page that doesn't exist (set 2026-12-24). A tool's token works only on `kairos-mcp`; the owner revokes a tool on Account → Connected AI tools, and disabling the OAuth server stops every tool at once.
- **In-app chat (S-17)**: the `task-chat` edge function uses the existing `ANTHROPIC_API_KEY` (no new secret) and writes through `public.apply_agent_changes` as the AI tool `kairos-chat`; it has no OAuth grant, so it never appears under Connected AI tools. Chat history is kept 7 days, at most 50 messages per conversation, in `public.chat_messages` (not synced); at most 100 owner messages a day (`public.chat_usage`). A turn is bounded at 8 model calls and 100 s, inside the 150 s wall clock.
- **Attachments (S-15)**: files live in the private Supabase Storage bucket `attachments` (10 MB a file, the app's document and image types; photos compressed on the device to a 2400 px long side). The app warns on Account → Storage from 800 MB and refuses new files at 1 GB. The nightly `attachments-purge` edge function (03:30 UTC; Vault secret `kairos_attachments_purge_url` with `kairos_cron_secret`) deletes files removed over 30 days ago and uploads left without a row after 30 days, and writes its `job_runs` row. The Pi backup copies the bucket over Supabase Storage's S3 endpoint (an S3 access key in the Pi's env file only) into a local mirror and an rclone `crypt` copy on Drive; see `ops/backup/`. Unlike the age-encrypted database dumps, the mirror on the Pi is not encrypted (the folder is readable only by the backup user); the Drive copy is.
- **Photo capture (S-14)**: a photo capture is saved on the device first, with the photo as its first attachment (S-15, compressed on the device to a 2400 px JPEG). A trigger on its attachment row queues a `public.photo_readings` row; the `read-photo` edge function (existing `ANTHROPIC_API_KEY`, Claude Haiku vision, 45 s a call, at most two attempts) downloads the photo with the server key and writes the reading with `public.apply_photo_reading` as the app's AI, one batch in `ai_changes`, undoable. It is the one exception to "notes are the owner's" (F8): it only appends the photo's details after the notes, never cutting the owner's text, and keeps the replaced text as a note version. It sets the title only while untouched and fills only empty dates the owner has not set. AI sort waits for a photo capture's reading (at most a day). The sweep `jobs.photo_reading_sweep()` runs every 5 minutes (Vault `kairos_read_photo_url` with `kairos_cron_secret`) and writes its `job_runs` row (`photo-reading`). Free plan: one download of a few hundred KB per reading (egress) and no extra storage beyond the attachment, already counted by Account → Storage; photos over 4 MB are not read.
- **Duplicate merges (S-16)**: on a task's first AI sort (any source: quick add, meetings, photos, AI tools, chat), the sort looks for an open top-level task captured earlier that is the same item: a `pg_trgm` shortlist (`public.merge_candidates`, at most 5, never the task's repeat series or a pair the owner said is not the same), then one Claude Haiku call (existing `ANTHROPIC_API_KEY`) only when the shortlist is not empty. At or above the learned merge bar (default 80%) it logs an `ai_changes` 'merge' suggestion on the newer task; a failing check never fails the sort. The owner's Merge (`public.merge_tasks`, online only) keeps the older task and records what it changed in `public.task_merges` (RLS, owner read only), so `public.undo_merge` can put it back while nothing was edited since. No new secret, job or bucket; Free plan: one small Haiku call per new task with a look-alike, and one index on open task titles.
- **Rollback**: `npx wrangler rollback <version-id>` restores a prior web version in seconds; database migrations do not roll back with it — fix forward with a new migration, and take a backup before any destructive migration.
- **Approval**: an agent may build, upload preview versions, read logs, and run local Supabase. A human approves production (by merging to `main`, which auto-deploys), destructive database migrations, secret rotation, and any Supabase plan or billing change.
- **Logs**: web deploys and versions via `npx wrangler deployments list` and the Actions run log; backend via Supabase function and Postgres logs (dashboard or Supabase MCP — verify tooling at setup); Pi agent via `journalctl` for its service. A daily heartbeat row written by every scheduled job makes silent scheduler failures visible.

## Supabase plan: Free (owner decision)

**Decision (2026-12-15):** Kairos stays on the Supabase Free plan; no upgrade to Pro is planned. Everything below is designed so Free is enough for one owner. Limits read from supabase.com/pricing and the platform docs on 2026-12-15; re-check them when planning a slice that leans on one.

| Free limit | What it means for Kairos |
|---|---|
| No automatic backups, no PITR | The Pi's nightly backup (`ops/backup/`) is the only backup. It must keep running (job heartbeat, F-03), and the monthly restore drill is not optional. |
| Paused after 7 days of low database activity; restorable for 1 year | Daily use of the app plus the nightly backup's `job_runs` insert keep it active. Supabase emails the owner a week before pausing. While paused, captures still save on the device first and wait in the queue (or the "couldn't sync" list, with Retry); they sync after **Resume project** in the dashboard. |
| 500 MB database | Ample for task text (thousands of tasks are a few MB). Email, meeting-note and chat originals are stored as text, never as raw MIME or HTML with inline images. |
| 1 GB file storage, 50 MB per upload | Photos and screenshots (S-05 calendar screenshots, S-14) are resized and compressed on the device before upload (long side ~1600 px, JPEG/WebP, a few hundred KB). Task attachments (S-15) are capped at 10 MB a file by the bucket and the app; photos are compressed to a 2400 px long side. Account → Storage warns from 800 MB and the app refuses new attachments at 1 GB. Removed files are deleted 30 days later by the nightly `attachments-purge` job. |
| 5 GB egress per month (all services together) | Sync must not refetch everything on every change once task counts grow (after S-03 import): move to incremental fetch (`updated_at` since the last sync) before or with S-03. Images are served as compressed copies. |
| 500,000 Edge Function invocations per month; 2 s CPU, 150 s wall clock, 256 MB per call | Fine for AI calls (they wait on the provider, not CPU). Long or multi-step agent work runs on the Pi, as already planned. Never call a function in a tight loop or per keystroke. |
| 200 concurrent Realtime connections, 2 M messages per month | Far above one owner's devices. |
| 1-day log retention | `job_runs` is the durable record for scheduled jobs; anything worth keeping longer is written to a table, not left in logs. |
| 2 active projects | Production only; development uses the local stack, not a second hosted project. |
| Over quota: grace period, then restrictions (read-only database, 402 on API requests, pause) | The sync engine treats 402 like an outage (retry, keep queued), never as a rejected change. Supabase's quota emails go to the owner. |

## Risk Register

| Risk | Source | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| Server output deployed to static host breaks the build | Devil's advocate / Research finding | H | M | Set `web.output` to `"single"` before the first deploy; record in AGENTS.md that Expo API routes are not used. |
| Stale cached page requests deleted bundles after deploy/rollback (blank app) | Devil's advocate / Pre-mortem | M | H | Network-first caching for `index.html`, cache-first only for hashed assets; versioned cache names; an in-app "update available — reload" prompt; test a deploy-then-reopen cycle on the iPhone. |
| Offline capture lost in a queue that never syncs | Pre-mortem | M | H | Persist the offline queue durably, show unsynced count in the UI, retry on reconnect and on app open; enforces the PRD "no task silently lost" guardrail. |
| Supabase free project pauses or runs out of quota | Unknown unknowns | M | H | Stay on Free (owner decision): design every slice within the Free budget below, keep daily database activity (app use plus the nightly backup's `job_runs` write), and act on Supabase's pause and quota emails. |
| No tested backup of the backend that holds every task | Pre-mortem | M | H | Free has no Supabase backups, so the Pi's nightly backup (verified restore, encrypted, mirrored to Drive) is the only one; monthly restore drill per `ops/backup/RESTORE.md`. |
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
