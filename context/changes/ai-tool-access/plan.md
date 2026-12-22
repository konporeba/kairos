# AI Tool Access Implementation Plan

## Overview

Roadmap S-18 (FR-008): let the owner's own AI tools read, create, update, complete, delete and plan tasks on the owner's behalf, with every change logged (before/after) and undoable. Tools connect to a remote MCP server (`kairos-mcp`, a Supabase Edge Function speaking Streamable HTTP) and sign in through Supabase Auth's OAuth 2.1 server, so Claude Code, claude.ai and the Claude iPhone app all work with one URL. An agent acts as the owner: its edits win like the owner's own, and each call is one batch in the AI change log that the owner can undo field by field or all at once.

## Current State Analysis

- **Change log and undo exist (S-04).** `public.ai_changes` ([20261217090000_ai_change_log.sql](../../../supabase/migrations/20261217090000_ai_change_log.sql)) holds one row per field with `before`/`after`, `kind` (`applied`/`suggested`), `status`, `model` and `batch_id`. It is written only by server functions (`apply_ai_sort`, `import_meeting_tasks`, the roll-over); the owner changes only `status` through `apply_changes`. Its `entity` column is constrained to `'task'`.
- **Undo is device-side.** `undoAi` ([sync-engine.ts:1115](../../../src/lib/sync-engine.ts#L1115)) writes each field's `before` back as an owner edit and marks the row `undone`; `canUndo` ([ai-changes.ts:208](../../../src/lib/ai-changes.ts#L208)) refuses when the field moved on since ("changed since"). A `created` row (meeting imports) undoes by deleting the task while it is `untouchedByOwner`. AI activity ([ai-activity.tsx](../../../src/app/ai-activity.tsx)) lists applied changes and suggestions per row.
- **Field ownership.** Every task field carries `field_edited_at` / `field_source` (`owner` | `ai`). `sync.apply_task_change` (latest: [20270111100000_research_hint.sql](../../../supabase/migrations/20270111100000_research_hint.sql)) merges later-wins per field and never lets an `ai` write overwrite an `owner` field. Its insert path takes `owner_id` from `auth.uid()`.
- **Postponements.** A trigger on `tasks` records an `owner` postponement when an owner-sourced due date moves to a later day ([20261220090000_postponements.sql](../../../supabase/migrations/20261220090000_postponements.sql)).
- **Planning is device-side.** `src/lib/day-plan.ts` builds the day's slots on the device; `day_plans` stores only the approved order, pins, planned ids and wrap-up; `meetings` and `week_plans` are separate tables.
- **Repeats are device-side.** Completing a repeating task creates the next copy on the device in the same outbox step ([sync-engine.ts:398](../../../src/lib/sync-engine.ts#L398), rules in pure `src/lib/recurrence.ts`, copied fields `SORTED_FIELDS` at [sync-engine.ts:62](../../../src/lib/sync-engine.ts#L62)); a partial unique index keeps one live copy per original.
- **AI sort** runs on new captures: the device invokes `ai-sort` with `taskIds`, and the `ai-sort-sweep` job (every 5 minutes) sorts anything with `ai_sorted_at is null`.
- **Edge functions** check callers themselves (`verify_jwt: false` in [config.jsonc](../../../supabase/config.jsonc)); `_shared/http.ts` provides `adminClient`, `ownerOf` (Bearer JWT → user id) and `CORS`.
- **OAuth server** is present but disabled in `config.jsonc` (`oauth_server.enabled: false`, `authorization_url_path: "/oauth/consent"`). `@supabase/supabase-js` 2.120 exposes `auth.oauth.getAuthorizationDetails / approveAuthorization / denyAuthorization / listGrants / revokeGrant`.
- **No restriction by token kind today.** RLS policies check only `owner_id = auth.uid()`. An OAuth-issued token is a normal Supabase user JWT (with a `client_id` claim), so without a guard a tool could call `apply_changes` or PostgREST directly and change tasks with no log row.

## Desired End State

- The owner adds `https://<project>.supabase.co/functions/v1/kairos-mcp` as a connector in Claude Code / claude.ai, signs in on a Kairos consent screen, taps Allow, and the tool can then list, search and read tasks, read lists/folders/tags/projects and a day's plan inputs, and create, update (including scheduling), complete and delete tasks.
- Every change a tool makes appears in AI activity under the tool's name, grouped per call ("Claude Code · changed 14 tasks"), with Undo all and per-field Undo; fields the owner changed since are skipped and reported.
- Account → Connected AI tools lists each tool with when it was connected and last used, and Disconnect revokes it.
- An OAuth token cannot read or change data any other way than through `kairos-mcp` (PostgREST, RPCs, Storage and other edge functions refuse it).
- Verify: `npm run test:db`, `npm run test:functions`, `npm test`, lint, typecheck pass; a manual Claude Code session completes the scenarios under Manual Testing Steps.

### Key Discoveries:

- `ai_changes.batch_id` already groups one AI run; reuse it as "one agent call" — no new grouping key.
- `canUndo` compares the task's current value with `after`, independent of source, so undo of owner-sourced agent writes works unchanged; `deleted_at` and `completed_at` undo as ordinary fields.
- `sync.apply_task_change` inserts with `auth.uid()`; a service-role caller has none (see Critical Implementation Details).
- `supabase/tests/rls_guard.test.sql` already enforces "RLS on every public table"; the new token guard gets the same kind of catalog-wide test.
- Edge functions mirror device logic rather than import `src/lib` (e.g. `task-research/research.ts` "mirrors … src/lib/ai-api.ts"); `recurrence.ts` has no imports, so it can be copied verbatim.

## What We're NOT Doing

- No REST API or local stdio MCP wrapper; MCP over Streamable HTTP only.
- No personal access tokens; OAuth only.
- No agent changes to folders, lists, tags, projects, goals, settings, meetings, day/week plans (read only where listed). No agent approval of a plan.
- No server-side copy of the day planner: `day_plan` returns stored inputs (approved order, pins, meetings, the day's tasks), not computed slots.
- No `undo` MCP tool; undo stays in the app.
- No per-hour throttle (only the per-call cap and read pagination).
- No kill switch toggle; Disconnect per tool is the control.
- No MCP sampling, resources or subscriptions (stateless server).
- No "how long did this take?" prompt for agent completions (S-19's one-tap duration stays in the app).
- Chat with tasks (S-17) is separate; it may reuse this change's write path later.

## Implementation Approach

Build bottom-up: one new SQL write path that every agent change goes through (applies as owner, logs, enforces the cap) plus a catalog-wide guard that shuts OAuth tokens out of every other path; then turn on OAuth with an in-app consent screen; then the MCP function that verifies the token, maps tools onto the write path and reads; finally the app surfaces (connected tools, grouped undo) and the documentation of the new hard-rule exception.

Owner decisions (2026-12-22): remote MCP server; OAuth via Supabase Auth; an agent acts as the owner (logged, undoable) — a named exception to "AI never overwrites a date, list or priority the owner set by hand"; soft delete allowed and undoable; "plan" = scheduling fields + reading the day's plan inputs; tasks only (read the rest); undo per call or per field; at most 50 tasks changed per call, reads at most 100 per page; server creates the next repeat copy; created tasks are saved first, then AI sort fills empty fields; Connected AI tools on Account.

## Critical Implementation Details

- **Owner on insert.** `sync.apply_task_change` takes `owner_id` from `auth.uid()`, which is null for the service role. `apply_agent_changes` must set the owner for the transaction (`set_config('request.jwt.claims', json_build_object('sub', p_owner, 'role', 'authenticated')::text, true)`) before calling it, or insert rows itself; a pgTAP test must prove a created task gets `p_owner`.
- **Log only what changed.** Like `apply_ai_sort`, snapshot each task before and after the merge and log only fields whose value actually changed and whose stamp is this call's; an equal value or a replay writes no row. Stamp with `greatest(now(), max(existing stamps) + 1 ms)` so a device clock running ahead never makes the agent's edit lose.
- **Guard ordering.** The restrictive policies must land in the same migration as (or before) enabling OAuth on the hosted project; enabling OAuth first opens an unlogged write path for as long as the gap lasts.
- **Postponements.** Agent writes are owner-sourced, so moving a due date later fires the existing owner-postponement trigger — intended (it acts as the owner), and covered by a test.

## Phase 1: Agent write path and token guard (database)

### Overview

A service-role RPC through which every agent change goes, the log columns that name the tool, a last-used table, and a guard that keeps OAuth tokens out of every other path.

### Changes Required:

#### 1. Agent write path

**File**: `supabase/migrations/20270113090000_agent_access.sql`

**Intent**: Add the tool identity to the log, record each tool's last use, and add one transactional entry point that applies an agent's task changes as the owner and logs every changed field in one batch.

**Contract**:
- `ai_changes`: add `client_id text` and `client_name text` (null for the app's own AI). `model` for agent rows is `'agent'`.
- `public.agent_clients (owner_id uuid, client_id text, client_name text, last_used_at timestamptz, primary key (owner_id, client_id))`, RLS select-only for the owner, written only by the server. Not synced to devices; read on demand.
- `public.apply_agent_changes(p_owner uuid, p_client_id text, p_client_name text, p_changes jsonb) returns jsonb` — security definer, execute granted to `service_role` only. `p_changes`: `[{op: 'create'|'update'|'complete'|'delete', task_id, fields?}]`, at most 50 distinct tasks (else `22023`, nothing applied). One `batch_id` per call. Ops:
  - `create`: new task (`title` required; `raw_input` defaults to title, `captured_at` = now), fields sourced `owner`, `ai_sorted_at` null; one `created` log row (`after` = `{title, due_date}`).
  - `update`: the allowed task fields (same list as `sync.apply_task_change` minus server bookkeeping: no `captured_at`, `repeat_of`, `meeting_note_id`, `completed_estimate_*`) merged with source `owner`; one `applied` row per changed field.
  - `complete`: sets `completed_at`; if the change carries `repeat_copy` (built by the function, Phase 3), inserts it in the same transaction (`on conflict do nothing` on the live-copy index) and logs it as `created`; an open time entry on the task is ended at the completion time (capped as the device does).
  - `delete`: sets `deleted_at` on the task and its live subtasks, one `applied` `deleted_at` row each.
  - Unknown task, another owner's task, or an unknown field: `22023`/`P0002`, whole call rolled back.
  - Upserts `agent_clients.last_used_at`. Returns `{batch_id, tasks: [...changed rows], changes: n, skipped: [{task_id, field, reason}]}`.

#### 2. Token guard

**File**: same migration

**Intent**: An OAuth token (JWT with a `client_id` claim) must never read or write through PostgREST, RPCs or Storage, so the MCP server — which logs — is the only door.

**Contract**:
- `sync.is_tool_token() returns boolean` — `(auth.jwt() ->> 'client_id') is not null`.
- For every table in `public` (loop over `pg_tables` in the migration): a `restrictive` policy `for all to authenticated using (not sync.is_tool_token()) with check (not sync.is_tool_token())`. Same on `storage.objects`.
- Every `public` function granted to `authenticated` that is `security definer` (and `apply_changes` / `apply_task_changes` for clarity) raises `42501` when `sync.is_tool_token()`.
- Future tables: covered by the guard test below, which fails until a new table gets the policy.

#### 3. Edge-function owner check

**File**: `supabase/functions/_shared/http.ts`

**Intent**: Existing functions must refuse OAuth tokens too.

**Contract**: `ownerOf` returns null when the verified user's token carries a `client_id` claim; new `toolOf(db, req)` returns `{ owner, clientId } | null` and accepts only tokens that carry one (used by `kairos-mcp`). Tests in `http_test.ts`.

#### 4. Tests

**File**: `supabase/tests/agent_access.test.sql`, `supabase/tests/tool_token_guard.test.sql`

**Intent**: Prove the write path's rules and the guard.

**Contract**: agent update overwrites an owner-set due date and logs before/after; equal value logs nothing; 51 tasks rejected with nothing applied; create gets `p_owner` and a `created` row; complete of a repeat with copy inserts one copy, a second copy is skipped; delete logs task and subtasks; moving a due date later records an `owner` postponement; another owner's task rejected; `authenticated` cannot execute `apply_agent_changes`. Guard: every public table has the restrictive policy (catalog query, like `rls_guard.test.sql`); with claims carrying `client_id`, select on `tasks` returns nothing and `apply_changes` raises; without it, the owner still reads and writes.

### Success Criteria:

#### Automated Verification:

- Migrations apply cleanly: `npm run db:reset`
- Database tests pass, including the new agent and guard tests: `npm run test:db`
- Function tests pass (`ownerOf` / `toolOf`): `npm run test:functions`
- Lint and typecheck pass: `npx expo lint && npm run typecheck`

#### Manual Verification:

- The app still syncs, captures and undoes AI changes normally against the local stack (owner tokens carry no `client_id`)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: OAuth sign-in for tools

### Overview

Turn on Supabase Auth's OAuth 2.1 server and give it a consent screen in the app.

### Changes Required:

#### 1. Auth config

**File**: `supabase/config.jsonc`

**Intent**: Enable the OAuth server with dynamic client registration (MCP clients register themselves) and the consent path, locally; the same settings are applied on the hosted project in the dashboard (owner-approved step).

**Contract**: `auth.oauth_server.enabled: true`, `allow_dynamic_registration: true`, `authorization_url_path: "/oauth/consent"`; `site_url` stays the app origin. Local JWT signing uses an asymmetric key (`signing_keys_path` to a gitignored ES256 key generated with `npx supabase gen signing-key`), documented in `supabase/README.md`.

#### 2. Consent screen

**File**: `src/app/oauth/consent.tsx`

**Intent**: Show which tool is asking and what it gets ("full read and write on your tasks; every change is logged and can be undone"), with Allow and Deny. A signed-out owner signs in first and returns to the same request.

**Contract**: reads `authorization_id` from the URL; `supabase.auth.oauth.getAuthorizationDetails(id)` → client name/redirect; `approveAuthorization(id)` / `denyAuthorization(id)` and follow the returned redirect. Errors (expired or unknown request) show a plain message, never a blank screen. Web only in practice; the route renders on native too.

#### 3. Hosted project check

**File**: `context/changes/ai-tool-access/change.md` (Production notes)

**Intent**: Record that the hosted project signs JWTs with an asymmetric key; if it is on the legacy HS256 secret, migrate in the dashboard (JWT Signing Keys → rotate to ES256, keep the legacy key as previous until existing sessions refresh). This is an owner-approved step; existing functions use `auth.getUser`, which accepts both.

### Success Criteria:

#### Automated Verification:

- Lint, typecheck, unit tests and web build pass: `npx expo lint && npm run typecheck && npm test && npm run build:web`
- Local auth exposes discovery: `curl -s http://127.0.0.1:55321/.well-known/oauth-authorization-server/auth/v1` returns JSON with `registration_endpoint` (port per local stack)

#### Manual Verification:

- On `npm run web`, a dynamically registered test client's authorize URL opens the consent screen; Allow returns to the client's redirect with a code; Deny returns an error to it
- Signed out, the consent link asks for sign-in first and then shows the same request
- The decoded access token carries `sub` = owner and a `client_id` claim

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: The MCP server

### Overview

The `kairos-mcp` edge function: OAuth-protected Streamable HTTP MCP server whose tools read through owner-filtered admin queries and write only through `apply_agent_changes`.

### Changes Required:

#### 1. Function and transport

**File**: `supabase/functions/kairos-mcp/index.ts`, `supabase/config.jsonc` (`"kairos-mcp": { "verify_jwt": false }`)

**Intent**: Serve MCP (official SDK per Supabase's "bring your own MCP" guide, current at implementation time — read the docs, don't write it from memory), answer OAuth protected-resource discovery so clients find Supabase Auth, and reject any request without a tool token (401 with `WWW-Authenticate` pointing at the resource metadata).

**Contract**: `POST /functions/v1/kairos-mcp` (Streamable HTTP, stateless, a fresh server per request); `/.well-known/oauth-protected-resource` metadata naming the project's auth issuer. Caller identity from `toolOf`; the tool's display name from the OAuth client (looked up once per request via the admin API, fallback "AI tool").

#### 2. Tools

**File**: `supabase/functions/kairos-mcp/tools.ts` (pure handlers with injected deps, like `ai-sort/sort.ts`), `tools_test.ts`

**Intent**: A small, well-described tool set; descriptions tell the agent that changes act as the owner, are logged and undoable, and are capped at 50 tasks per call.

**Contract**:
- Reads (owner-filtered, live rows, trimmed fields: id, title, dates/times, duration, list, tags, project, quadrant inputs, waiting-for, completed, checklist, subtask parent — no change history):
  - `list_tasks({list_id?, project_id?, tag_id?, due_from?, due_to?, status: open|completed|all, cursor?})` — at most 100 per page, `next_cursor`.
  - `search_tasks({query, include_completed?})` — reuses the S-23 search (`search_completed_tasks` for completed; title/notes/keyword match for open), at most 100.
  - `get_task({task_id})` — the task with subtasks and checklist.
  - `list_containers()` — lists, folders, tags, projects (ids and names).
  - `day_plan({date?})` — the day's `day_plans` row (order, pins, approved_at), meetings, work hours, and the tasks due or starting that day; date defaults to today in the owner's time zone.
- Writes (each one call of `apply_agent_changes`, so one batch):
  - `create_tasks({tasks: [...]})`, `update_tasks({changes: [{task_id, fields}]})` (includes scheduling: `start_date`, `start_time`, `duration_minutes`, `due_date`, `due_time`), `complete_tasks({task_ids})`, `delete_tasks({task_ids})`.
  - Input validated (zod) with readable errors; over 50 → error before any write.
  - Returns what changed, what was skipped and why, and the batch id.
- After `create_tasks`, call the AI sort for the new ids (shared module from `ai-sort`, best effort, errors swallowed and logged); the sweep catches anything missed.

#### 3. Repeat copy

**File**: `supabase/functions/_shared/recurrence.ts` (verbatim copy of `src/lib/recurrence.ts`), `supabase/functions/kairos-mcp/repeat.ts`, `src/lib/__tests__/recurrence-copy.test.ts`

**Intent**: Completing a repeating task through a tool creates the next copy exactly as the device would.

**Contract**: `repeat.ts` builds the copy row (next due from `nextDue`, `repeat_of`, copied fields per `SORTED_FIELDS` with their sources, open subtasks copied) and passes it in the `complete` op. A Jest test fails when the two `recurrence.ts` files differ byte for byte. Deno tests share fixtures with `src/lib/__tests__/recurrence.test.ts` cases for at least weekly, monthly-by-day, from-completion and ended series.

### Success Criteria:

#### Automated Verification:

- Function tests pass (tools, validation, cap, repeat copy, auth rejection): `npm run test:functions`
- Unit tests pass, including the recurrence copy guard: `npm test`
- Database tests still pass: `npm run test:db`
- Lint and typecheck pass: `npx expo lint && npm run typecheck`

#### Manual Verification:

- Local: `npx supabase functions serve kairos-mcp`, add it to Claude Code (`claude mcp add --transport http kairos <url>`), sign in through the consent screen, and run: list today's tasks; create a task with a due date; move a task the owner dated by hand to Friday; complete a repeating task (next copy appears); delete a task with subtasks
- A request with the owner's app token (no `client_id`) gets 401
- Created tasks get list/tags/priority from AI sort within seconds, without overwriting fields the tool set

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: App control, grouped undo, docs

### Overview

The owner sees and revokes connected tools, undoes a whole agent call in one tap, and the docs record the new exception.

### Changes Required:

#### 1. Connected AI tools

**File**: `src/app/account.tsx`, `src/components/connected-tools.tsx`, `src/lib/agent-tools.ts`

**Intent**: A "Connected AI tools" section: each grant's client name, connected date and last used (from `agent_clients`), with Disconnect (confirm, then `auth.oauth.revokeGrant({clientId})`); empty state explains how to connect (the MCP URL, copyable).

**Contract**: `listAgentTools(): Promise<{clientId, name, grantedAt, lastUsedAt | null}[]>` merging `auth.oauth.listGrants()` with `agent_clients`; offline shows a "can't load right now" line, never an empty list that looks like "none connected".

#### 2. Grouped undo on AI activity

**File**: `src/lib/ai-changes.ts`, `src/app/ai-activity.tsx`, `src/lib/sync-engine.ts`

**Intent**: Agent changes appear as one group per batch ("Claude Code · changed 14 tasks · 2 min ago") that expands to per-field rows; Undo all undoes every undoable row in the batch through the existing `undoAi`, then reports "Undid 12 · 2 changed since" via the undo toast.

**Contract**: `aiChangeEntity.columns` adds `client_id, client_name`; `AiChange` gets `clientId` / `clientName`; `agentBatches(changes): {batchId, clientName, createdAt, changes}[]` (pure, tested); `fieldLabel` covers `deleted_at` ("Deleted"), `completed_at` ("Completed"), the schedule fields; a `deleted_at` undo also restores the subtasks deleted in the same batch. Existing AI-sort and meeting rows keep their current layout.

#### 3. Docs

**Files**: `AGENTS.md`, `context/foundation/prd.md`, `context/foundation/infrastructure.md`, `supabase/README.md`

**Intent**: Record the decisions where future agents and the owner will look.

**Contract**:
- AGENTS.md hard rules: third named exception — "the owner's AI tools (S-18, `kairos-mcp`) act as the owner: their edits may change what the owner set, each logged in `ai_changes` with the tool's name and undoable; OAuth tokens reach data only through `kairos-mcp` (restrictive `client_id` policies on every table; `npm run test:db` fails otherwise)."
- PRD FR-008: dated note (2026-12-22) with the owner's resolution.
- infrastructure.md: OAuth server on, asymmetric JWT signing required, `kairos-mcp` in the function list, connector URL, revocation via Account.
- supabase/README.md: local signing key and testing with an MCP client.

### Success Criteria:

#### Automated Verification:

- Unit tests pass (`agentBatches`, labels, batch undo incl. subtasks): `npm test`
- Lint, typecheck and web build pass: `npx expo lint && npm run typecheck && npm run build:web`
- All database and function tests pass: `npm run test:db && npm run test:functions`

#### Manual Verification:

- After a tool changes 10+ tasks, AI activity shows one group with the tool's name; Undo all restores them; a field edited in the app in between is reported as changed since and kept
- Undo of a tool's delete brings back the task and its subtasks
- Account lists the tool with last used; Disconnect makes its next MCP call fail with 401 and it disappears from the list
- On the iPhone Home Screen app, both screens fit and read well

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `agentBatches` grouping and ordering; labels for new fields; batch undo skipping changed-since fields and restoring deleted subtasks.
- `recurrence.ts` copy is byte-identical.

### Integration Tests:

- pgTAP: `apply_agent_changes` (ownership override, no-op logging, cap, create owner, repeat copy once, delete with subtasks, postponement, cross-owner refusal, grants) and the catalog-wide token guard.
- Deno: tool validation and cap, reads trimmed and paginated, auth (no token, app token, tool token), repeat copy from shared fixtures, AI sort called after create and failures swallowed.

### Manual Testing Steps:

1. Connect Claude Code to local `kairos-mcp`, approve on the consent screen.
2. Ask it to list today's tasks and today's plan; compare with Today.
3. Ask it to move a task the owner dated by hand to Friday; confirm the date moved, a postponement counted, and AI activity shows it under "Claude Code".
4. Ask it to move all Q3 tasks to next week; Undo all in AI activity.
5. Complete a repeating task through it; the next copy shows in the app.
6. Delete a task with subtasks through it; undo restores both.
7. Disconnect on Account; the next tool call fails.
8. With the tool token, call PostgREST `tasks` and `rpc/apply_changes` directly with curl: both refused.

## Performance Considerations

Within Supabase Free: one function invocation per tool call (far below 500k/month); reads are capped at 100 rows and trimmed, keeping egress small; writes are capped at 50 tasks. `agent_clients.last_used_at` is upserted at most once per call. The function is I/O-bound (no AI calls except the best-effort sort trigger).

## Migration Notes

- Non-destructive: new columns, table, policies and functions. Take the usual Pi backup before pushing.
- Order on production: push the migration (guard first), deploy `kairos-mcp`, then (owner-approved) confirm asymmetric JWT signing and enable the OAuth server with dynamic registration in the dashboard; deploy the web app with the consent screen before the first connection.
- Rollback: disable the OAuth server in the dashboard (all tool access stops); the guard and columns can stay.

## References

- Roadmap: `context/foundation/roadmap.md` S-18
- Change log and undo: `context/archive/2026-12-15-ai-auto-sort/`
- Meeting-created tasks (`created` rows): `context/archive/2026-12-20-meeting-action-items/`
- Supabase BYO MCP: https://supabase.com/docs/guides/getting-started/byo-mcp
- Supabase OAuth server for MCP: https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Agent write path and token guard (database)

#### Automated

- [x] 1.1 Migrations apply cleanly: `npm run db:reset` — f796081
- [x] 1.2 Database tests pass, including the new agent and guard tests: `npm run test:db` — f796081
- [x] 1.3 Function tests pass (`ownerOf` / `toolOf`): `npm run test:functions` — f796081
- [x] 1.4 Lint and typecheck pass: `npx expo lint && npm run typecheck` — f796081

#### Manual

- [x] 1.5 The app still syncs, captures and undoes AI changes normally against the local stack — f796081

### Phase 2: OAuth sign-in for tools

#### Automated

- [x] 2.1 Lint, typecheck, unit tests and web build pass — 84b53eb
- [x] 2.2 Local auth exposes OAuth discovery with `registration_endpoint` — 84b53eb

#### Manual

- [x] 2.3 Consent screen: Allow returns a code, Deny returns an error — 84b53eb
- [x] 2.4 Signed out, consent asks for sign-in first and returns to the request — 84b53eb
- [x] 2.5 Access token carries `sub` = owner and `client_id` — 84b53eb

### Phase 3: The MCP server

#### Automated

- [x] 3.1 Function tests pass (tools, validation, cap, repeat copy, auth rejection): `npm run test:functions` — 9f089fc
- [x] 3.2 Unit tests pass, including the recurrence copy guard: `npm test` — 9f089fc
- [x] 3.3 Database tests still pass: `npm run test:db` — 9f089fc
- [x] 3.4 Lint and typecheck pass — 9f089fc

#### Manual

- [x] 3.5 Claude Code against local `kairos-mcp`: list, create, override owner date, complete repeat, delete with subtasks — 9f089fc
- [x] 3.6 Owner app token gets 401 — 9f089fc
- [x] 3.7 Created tasks are sorted without overwriting tool-set fields — 9f089fc

### Phase 4: App control, grouped undo, docs

#### Automated

- [x] 4.1 Unit tests pass (`agentBatches`, labels, batch undo incl. subtasks): `npm test` — 8bedf2c
- [x] 4.2 Lint, typecheck and web build pass — 8bedf2c
- [x] 4.3 All database and function tests pass — 8bedf2c

#### Manual

- [x] 4.4 AI activity groups a tool's call; Undo all works and keeps changed-since fields — 8bedf2c
- [x] 4.5 Undo of a tool's delete restores task and subtasks — 8bedf2c
- [x] 4.6 Account lists the tool with last used; Disconnect cuts it off — 8bedf2c
- [x] 4.7 Both screens fit and read well on the iPhone Home Screen app — 8bedf2c
