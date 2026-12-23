# Supabase

This directory holds the local configuration for your Supabase project, along with the migrations, functions, and seed data you add over time. Commit it to version control, but leave out local CLI state such as `.temp/` and any file with secrets, like `functions/.env`.

Run `supabase --help` to see what the CLI can do, or read the [local development guide](https://supabase.com/docs/guides/local-development).

[Supabase](https://supabase.com) is an open source Postgres development platform.

## AI tools (S-18): OAuth sign-in locally

The local stack runs Supabase Auth's OAuth 2.1 server (`auth.oauth_server` in `config.jsonc`) with dynamic client registration; `site_url` is the Expo web dev server (`http://localhost:8081`), where the consent screen (`src/app/oauth/consent.tsx`) lives. Run `npm run web`, then:

1. Register a client: `POST http://127.0.0.1:55321/auth/v1/oauth/clients/register` with `{"client_name", "redirect_uris", "token_endpoint_auth_method": "none"}`.
2. Open `http://127.0.0.1:55321/auth/v1/oauth/authorize?response_type=code&client_id=…&redirect_uri=…&code_challenge=…&code_challenge_method=S256&state=…` in the browser: it lands on `/oauth/consent`.
3. Allow returns to the redirect URI with a code; exchange it at `/auth/v1/oauth/token` (with the PKCE verifier). The access token carries a `client_id` claim, so PostgREST, Realtime, Storage and the other edge functions refuse it: tools reach data only through `kairos-mcp`.

Local tokens are ES256 (the CLI's default signing key); no signing key file is needed.

To connect a real MCP client to the local server:

1. `npx supabase functions serve kairos-mcp` (verify_jwt is off for it in `config.jsonc`; it checks the tool token itself).
2. `claude mcp add --transport http kairos-local http://127.0.0.1:55321/functions/v1/kairos-mcp`, then `/mcp` in Claude Code to sign in. The client finds Supabase Auth through `…/kairos-mcp/oauth-protected-resource`, registers itself and opens the consent screen.

## In-app chat (S-17): running it locally

The chat (`functions/task-chat`) acts as the owner through the same logged write path as the AI tools (`public.apply_agent_changes`, AI tool `kairos-chat`, named "Kairos chat"). It needs `ANTHROPIC_API_KEY` in `functions/.env`.

- **With the app:** `npx supabase functions serve task-chat --env-file supabase/functions/.env`, then `npm run web` → Today → Chat.
- **Live check** (real model, local stack, by hand; never in CI). It seeds its own tasks for the seeded owner, runs six scenarios (a question, an ambiguous move and a tap on one of its choices, a group move and a delete that wait for Confirm, a question about a task's research), prints each transcript and its tool calls, then deletes what it made. It refuses any non-local URL. From the repo root:

  ```bash
  eval "$(npx supabase status -o env | grep -E '^(API_URL|SERVICE_ROLE_KEY)=')"
  SUPABASE_URL=$API_URL SUPABASE_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY ANTHROPIC_API_KEY=… \
    npx -y deno@2.9.9 run -A supabase/functions/task-chat/live_check.ts
  ```

  It ends with "6/6 scenarios held" when the model asked, proposed and answered as expected.

## Attachments (S-15): bucket and nightly clean-up

Files live in the private `attachments` bucket (`config.jsonc` → `storage.buckets`: 10 MiB a file, the app's file types) at `<owner id>/<file id>`. The device uploads the file first, then syncs the `task_attachments` row; the row is refused while its file is missing.

The `attachments-purge` function deletes files whose every row was removed (or whose task was deleted) over 30 days ago, and uploads with no row after 30 days (a row can wait in an offline device's outbox). It marks the rows `purged_at`, so they leave every device. The job `jobs.attachments_purge()` calls it nightly at 03:30 UTC (`pg_cron`, migration `20270117120000`). It needs two Vault secrets, as the other jobs do:

```sql
select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/attachments-purge', 'kairos_attachments_purge_url');
-- kairos_cron_secret already exists (same value as the KAIROS_CRON_SECRET function secret).
```

Without them every run is a failed `attachments-purge` row ("Not set up: …"), which Account → Scheduled jobs shows as "Attachment clean-up". Deploy with `npx supabase functions deploy attachments-purge` (verify_jwt is off; it checks `x-kairos-cron` itself). To try it locally: `npx supabase functions serve attachments-purge --env-file supabase/functions/.env`, then `curl -X POST http://127.0.0.1:55321/functions/v1/attachments-purge -H "x-kairos-cron: $KAIROS_CRON_SECRET"`.

## Photo capture (S-14): read-photo and its sweep

A photo capture is a task with `capture_kind = 'photo'` whose photo is an attachment with `read_mode` (`new` for a capture, `add` for "Read a photo" on an open task). When that attachment row arrives, a trigger queues a `photo_readings` row; the app then calls `read-photo` with the attachment's id. The function downloads the photo with the server key, reads it with Claude Haiku vision (45 s, no retries), and writes the result with `public.apply_photo_reading` as the app's AI, in one batch logged in `ai_changes` (batch id = the reading's id). The batch holds the title while it is untouched, empty dates, the details appended to the notes (with a note version), further items as subtasks, and "keep?" when the AI was unsure. It then asks AI sort to sort the task (AI sort skips a fresh photo capture until its reading has finished). A reading is tried at most twice; then it fails with a reason the task screen shows, and the owner can tap Try again (`retry_photo_reading`, 10 a day).

The job `jobs.photo_reading_sweep()` runs every 5 minutes (migration `20270118110000`) and reads up to 3 photos the app didn't get read. It needs one more Vault secret:

```sql
select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/read-photo', 'kairos_read_photo_url');
-- kairos_cron_secret already exists (same value as the KAIROS_CRON_SECRET function secret).
```

Without it every run is a failed `photo-reading` row ("Not set up: …"), which Account → Scheduled jobs shows as "Photo reading". Deploy with `npx supabase functions deploy read-photo ai-sort` (verify_jwt is off; it checks the owner's token or `x-kairos-cron` itself; `ai-sort` shares the sort code it calls). To try it locally: `npx supabase functions serve read-photo --env-file supabase/functions/.env` (it uses `ANTHROPIC_API_KEY`), then capture a photo in `npm run web`, or run the sweep with `curl -X POST http://127.0.0.1:55321/functions/v1/read-photo -H "x-kairos-cron: $KAIROS_CRON_SECRET"`.
