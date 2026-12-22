---
change_id: ai-tool-access
title: AI tool access
status: implementing
created: 2026-12-22
updated: 2026-12-22
---

## Notes

Roadmap S-18 (FR-008): the owner's own AI tools (Claude Code, claude.ai, the Claude iPhone app, other MCP clients) read, create, update, complete, delete and plan tasks on the owner's behalf through a remote MCP server (`kairos-mcp` edge function) behind Supabase Auth's OAuth 2.1 server. Agent writes count as the owner's edits and are logged in `ai_changes` (tool name, one batch per call) so each field or a whole call can be undone. Prerequisite S-04 (AI change log, undo) is archived.

## Production notes

- 2026-12-22: the hosted project's JWKS (`/auth/v1/.well-known/jwks.json`) publishes an ES256 key, so OAuth tokens are asymmetric already; no JWT key rotation needed. Local CLI v3.6 also signs ES256 by default (no `signing_keys_path`).
- Still to do on the hosted project (owner-approved, after the phase 1 migration is pushed): Authentication → OAuth Server → enable, allow dynamic registration, authorization path `/oauth/consent`; the Site URL is the app's production origin.
- OAuth discovery is served at `<project>/auth/v1/.well-known/oauth-authorization-server` (the root-level `/.well-known/oauth-authorization-server/auth/v1` form 404s on the local stack).
- The consent API only approves a request whose details were fetched first (`getAuthorizationDetails`); the consent screen always does that.
