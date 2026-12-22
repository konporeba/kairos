# AI Tool Access — Plan Brief

> Full plan: `context/changes/ai-tool-access/plan.md`

## What & Why

Roadmap S-18 (FR-008): the owner's own AI tools (Claude Code, claude.ai, the Claude iPhone app, other MCP clients) can read, create, update, complete, delete and plan Kairos tasks on the owner's behalf. Every change is logged with before/after values and can be undone. This is the "integrated with my harness" half of the PRD's pain: agents can manage tasks directly instead of the owner copying things across by hand.

## Starting Point

S-04 built the AI change log (`ai_changes`, before/after, `batch_id`) and device-side undo (`undoAi`, AI activity). Task fields record whether the owner or the AI set them, and an AI write never overwrites the owner's. The day plan is computed on the device, and repeat copies are created on the device. The OAuth server in `config.jsonc` exists but is disabled, and nothing stops a token from reaching data by some path other than the logged one.

## Desired End State

The owner adds one connector URL in a Claude client, signs in on a Kairos consent screen and taps Allow. From then on the tool can work with tasks and read the day's plan inputs. Each call shows up in AI activity under the tool's name as one group, with Undo all or per-field Undo. Account lists connected tools with when each was last used, and Disconnect revokes one. OAuth tokens reach data only through the MCP server.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Connection | Remote MCP server (`kairos-mcp` edge function, Streamable HTTP) | Works from every device and client with nothing installed |
| Auth | OAuth 2.1 via Supabase Auth, dynamic client registration, in-app consent | It's the only option claude.ai and the iPhone app accept, and each tool can be revoked separately |
| Who an agent is | Acts as the owner: its writes can overwrite fields the owner set, and are logged and undoable | Matches "equivalent to the owner"; documented as a named exception to the hard rule |
| Delete | Soft delete allowed, undoable (with subtasks) | Cleanup without a trip to the app; nothing is lost |
| "Plan" | Scheduling fields plus reading the day's stored plan inputs | Reuses the device planner; no second copy of it |
| Entities | Change tasks only; read lists, folders, tags and projects | Smallest surface; the log stays task-only |
| Undo | One batch per call: Undo all, or per field | One tap fixes a bad bulk change |
| Limits | 50 tasks changed per call; reads at most 100 per page, trimmed fields | Caps the damage of one bad call and keeps egress inside the Free plan |
| Repeats | Server creates the next copy (byte-identical `recurrence.ts`, guarded by a test) | The series never breaks when an agent completes a task |
| New tasks | Saved first as the owner's, then AI sort fills empty fields | Same path as quick capture; the hard rule "save before AI" holds |
| Control | Connected AI tools on Account (`listGrants` / `revokeGrant` + last used) | The owner sees and cuts access in one tap |
| Bypass guard | Restrictive `client_id` policies on every table and Storage, plus RPC and `ownerOf` checks | Without it, a tool could call `apply_changes` and skip the log |

## Scope

**In scope:** the `apply_agent_changes` RPC and log columns, the token guard, OAuth enablement and the consent screen, the MCP server with read, write and plan tools, the server-side repeat copy, Connected AI tools, grouped undo, and docs (AGENTS.md exception, PRD note, infrastructure).

**Out of scope:** REST API or a local MCP wrapper, personal tokens, agent edits to lists, tags, folders, projects, settings or plans, plan approval by agents, a server-side planner, an undo MCP tool, an hourly throttle, a kill switch, MCP sampling, and chat with tasks (S-17).

## Architecture / Approach

MCP client → (OAuth through Supabase Auth and the `/oauth/consent` screen) → `kairos-mcp` edge function. The function verifies a token that carries `client_id`, then serves reads as owner-filtered admin queries. Every write goes through one SQL call, `apply_agent_changes`. In one transaction it applies the changes as the owner, logs each changed field in `ai_changes` with the tool's name under one batch, and enforces the 50-task cap. Devices pick the changes up through normal sync, and AI activity groups them by batch for undo.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Write path and guard (DB) | Logged agent RPC, tool identity, last-used table, catalog-wide token guard | Insert path relies on `auth.uid()`; a table missed by the guard |
| 2. OAuth sign-in | OAuth server on, consent screen, asymmetric JWT check | Hosted project may still sign with legacy HS256 (rotation is a step the owner approves) |
| 3. MCP server | `kairos-mcp` with read, write and plan tools, repeat copy, AI sort hand-off | MCP SDK and auth middleware APIs are new; read the current docs |
| 4. App control and docs | Connected AI tools, grouped Undo all, docs | Batch undo must restore deleted subtasks and skip fields changed since |

**Prerequisites:** S-04 (done); local Supabase stack; owner approval for enabling OAuth and any JWT key rotation on the hosted project.
**Estimated effort:** ~4 sessions, one per phase.

## Open Risks & Assumptions

- Supabase's OAuth server and the MCP auth middleware are recent; the docs don't confirm whether the OAuth server is in beta or included on the Free plan. If it isn't on Free, the fallback is personal tokens (a re-plan).
- If the hosted project signs JWTs with HS256, rotating to ES256 is needed before tools can connect.
- An agent overwriting owner-set fields is a deliberate weakening of a hard rule, contained by logging, per-call undo and the 50-task cap.

## Success Criteria (Summary)

- From Claude Code or claude.ai, the owner can ask for "move all my Q3 tasks to next week" and it happens, and one tap in AI activity undoes it.
- No agent change bypasses the log: OAuth tokens are refused everywhere except `kairos-mcp`.
- Disconnecting a tool on Account stops it at once.
