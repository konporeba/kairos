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
