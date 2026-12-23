---
change_id: ai-tool-access
title: AI tool access
status: archived
created: 2026-12-22
updated: 2026-12-23
archived_at: 2026-12-23T11:27:32Z
---

## Notes

Roadmap S-18 (FR-008): the owner's own AI tools (Claude Code, claude.ai, the Claude iPhone app, other MCP clients) read, create, update, complete, delete and plan tasks on the owner's behalf through a remote MCP server (`kairos-mcp` edge function) behind Supabase Auth's OAuth 2.1 server. Agent writes count as the owner's edits and are logged in `ai_changes` (tool name, one batch per call) so each field or a whole call can be undone. Prerequisite S-04 (AI change log, undo) is archived.

## Production notes

- 2026-12-22: the hosted project's JWKS (`/auth/v1/.well-known/jwks.json`) publishes an ES256 key, so OAuth tokens are asymmetric already; no JWT key rotation needed. Local CLI v3.6 also signs ES256 by default (no `signing_keys_path`).
- Still to do on the hosted project (owner-approved, after the phase 1 migration is pushed): Authentication → OAuth Server → enable, allow dynamic registration, authorization path `/oauth/consent`; the Site URL is the app's production origin.
- OAuth discovery is served at `<project>/auth/v1/.well-known/oauth-authorization-server` (the root-level `/.well-known/oauth-authorization-server/auth/v1` form 404s on the local stack).
- The consent API only approves a request whose details were fetched first (`getAuthorizationDetails`); the consent screen always does that.
- After the hosted push, before connecting a tool for real: get a tool token with the README's register → authorize → token steps against the hosted project, then call `GET /rest/v1/tasks` and `POST /rest/v1/rpc/apply_changes` with it (plus the publishable key). Both must fail with 403 / `42501` "AI tools reach Kairos only through kairos-mcp". pgTAP checks only that `pgrst.db_pre_request` is set on `authenticator`, not that hosted PostgREST runs it. Revoke the test grant on Account afterwards.

## Deviations from the plan (accepted in the implementation review, 2026-12-22)

- The 50-task cap counts the tasks a call names (distinct ids). Subtasks deleted with their parent and a completed task's repeat copy follow the named task and are not counted; every one of them is still logged in the call's batch and undone by Undo all.
- `skipped` entries returned by `apply_agent_changes` (and the tools) carry `{task_id, op, reason}`: a skip is per task operation (nothing changed, already completed, next copy already exists, deleted with its parent), not per field.
- The local `site_url` is `http://localhost:8081` (the Expo web dev server, where the consent screen lives), not `http://127.0.0.1:3000`. The hosted Site URL is the production origin.
- Open subtasks of a repeat copy are copied by the database (`sync.copy_missing_subtasks`, run by `sync.apply_task_change` on insert), as for the device, instead of by `kairos-mcp/repeat.ts`.
- Agent cards in AI activity are always shown expanded, with Undo all; the undo line reads "Undid 12 · 2 changed since, left as they are".
