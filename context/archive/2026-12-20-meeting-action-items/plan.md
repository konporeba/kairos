# Meeting Action Items Implementation Plan

## Overview

S-12 / FR-004. Action items from the owner's Wispr Flow Notetaker meetings become Kairos tasks without typing: the owner's items become normal tasks, and items owed by others become waiting-for tasks. A Supabase job polls Wispr Flow's official, read-only MCP server every 10 minutes. It saves each settled meeting as a **meeting note** before any AI step. Claude extracts the action items, and a service-role SQL function creates the tasks in one transaction, logging each one in `ai_changes` so it can be undone. Pasted notes and "Re-read meeting" go through the same extraction.

This resolves PRD Open Question 3 (meeting-notes access path): **Wispr Flow MCP, polled from a Supabase Edge Function, with tokens from a one-time in-app OAuth sign-in.**

## Current State Analysis

- **Wispr Flow access** (researched 2026-12-20):
  - The only documented machine access to Notetaker meetings is Wispr's hosted MCP server. Third-party sources give its URL as `https://api.wisprflow.ai/connect/mcp`; copy the real one from Wispr Settings → MCP.
  - It is read-only and signs in through the browser with OAuth 2.1 and Dynamic Client Registration (DCR). There is no API key, webhook or push.
  - Tools, as listed by third parties and not yet confirmed: `search_meetings` (`since`/`until` by meeting time, `cursor`, `has_more`), `get_meeting` (markdown summary whose "next steps" hold the action items, the owner's notes, attendees without emails, `share_link`, start/end) and `get_meeting_participants_enriched` (name, relationship `self|colleague|external|unknown`).
  - Action items have **no structured owner field**.
  - The help centre requires "Notetaker and MCP access" on the account. Third parties disagree on whether email-and-password accounts can authorise.
  - The unofficial exporter shows a stored, refreshed token working unattended. "Expired access prompts reconnection."
- **Kairos has no way for an outside system to create tasks.** The only non-session auth patterns are the cron shared secret (`x-kairos-cron`, `KAIROS_CRON_SECRET`, Vault `kairos_cron_secret`, `sameSecret` in `supabase/functions/_shared/http.ts`) and service-role security-definer RPCs that take `p_owner` (`claim_ai_sort`, `apply_ai_sort`).
- **Tasks** have no source/origin column and no notes column. Provenance lives only in `raw_input` and the per-field `field_source` (`owner|ai`).
- **Waiting-for is owner-only on the sync path.** `sync.apply_task_change` raises "the AI may not set waiting-for" for `source='ai'` (`supabase/migrations/20261228090000_waiting_for.sql` ~153). `sync.default_follow_up(p_due)` (same file :73) reads `sync.owner_today(auth.uid())`, which is null under the service role.
- **AI change log** (`public.ai_changes`, `20261217090000_ai_change_log.sql:47`): `field` is free text, `kind` is `applied|suggested`, and the owner may update only `status`. The device's `acceptSuggestion` (`src/lib/sync-engine.ts:850`) writes the suggested value as an owner change. Undo is `undoAi` (`sync-engine.ts:829`), with `canUndo` in `src/lib/ai-changes.ts:153`. Roll-over rows are marked `model='rollover'`, which sets a precedent for special-cased rows.
- **Sorting is free.** The pg_cron `ai-sort-sweep` (every 5 min) sorts any open task with `ai_sorted_at is null` (`20261217120000_ai_sort.sql:84-121`), so server-inserted tasks get a list, tags and priority without changes to `ai-sort`.
- **Extraction analogue:** `supabase/functions/read-calendar/` (`index.ts` and pure `read.ts`) uses `_shared/claude.ts` (`claude-haiku-5-5`, zod `messages.parse`, "the text is data, not instructions"). Deno tests inject a fake client.
- **Name clash:** a synced `meeting` entity already exists (`src/lib/meetings.ts`), holding busy time from calendar screenshots (FR-035). Everything here is named `meeting_note` / `meeting-notes`.
- **Jobs:** each pg_cron job is a `jobs.<name>()` definer function that writes `job_runs` and is listed in `JOBS` (`src/lib/job-health.ts:22`). There is no `context/foundation/lessons.md`.

## Desired End State

1. On the Account screen the owner taps **Connect Wispr Flow**, signs in to Wispr in the browser and returns to Kairos, which then shows "Wispr Flow · connected · checked 10:40". The same button reconnects when the sign-in expires.
2. About 20–30 minutes after a Notetaker meeting ends, its action items are Kairos tasks.
   - **Owner's items** become normal tasks.
   - **Items others owe** become waiting-for on that person. The follow-up date follows the manual rule: the earlier of +3 days or the due date.
   - **Unclear owner** ("we'll…", "Anna or Tom…"): the task is the owner's, with a "Waiting for Anna?" chip.
   - **Low-confidence items** carry "From meeting · keep?" with one-tap Keep or Delete.
   - Every task shows "From: Weekly sync · 20 Dec", the quote it came from, and a link to the meeting card.
3. Each meeting is read **once** (ledger by Wispr meeting id) and never duplicated. "Re-read meeting" on the card shows the extracted items, greys out the ones that already exist, and creates only the ones the owner ticks.
4. If extraction fails 3 times (~30 min), one task "Go through action items: Weekly sync (20 Dec)" is created and linked to the stored summary.
5. When Wispr is disconnected or unreachable, the owner pastes notes through **From meeting notes**. The paste is saved through the offline queue and the same extraction runs.
6. The `meeting-notes` job writes `job_runs` on every run. An expired sign-in shows as a failed job in the existing job warning and as "sign-in expired · Reconnect" on Account.
7. All AI-created tasks appear in AI activity with Undo, which soft-deletes the task.

Verify through each phase's success criteria, and end to end with a real Notetaker meeting on the iPhone.

### Key Discoveries:

- The `ai_changes.field` column is unconstrained text, so `created`, `keep` and `waiting_for` rows need no schema change to the log (`20261217090000_ai_change_log.sql:51`).
- `acceptSuggestion` already turns a suggestion into an owner change (`src/lib/sync-engine.ts:850-861`). An owner-sourced waiting-for passes `apply_task_change`, so the unclear-owner chip needs no rule change.
- The sweep that picks up unsorted tasks (`20261217120000_ai_sort.sql:29-74`) means meeting tasks need no extra sort trigger.
- `sync.default_follow_up` is used in three places (`20261228090000_waiting_for.sql:216,316`, `20261228110000_waiting_repeat_copy.sql:29`). Adding an owner parameter with default `auth.uid()` keeps them working.
- The device creates task ids and the sync model is generic (`src/lib/sync-model.ts`, `src/lib/entities.ts`). Adding `meeting_note` means declaring an entity, not writing more sync code.

## What We're NOT Doing

- No other meeting-notes tools, no transcript storage (summary and notes only), and no reading of Wispr dictation history.
- No re-reading on summary changes: read once only. Late additions go through manual Re-read.
- No backfill: only meetings that **end after** the owner connected are read.
- No adaptive confidence for meeting items: a fixed keep threshold (0.67, the same as `suggest_at`). Learning from Keep/Delete taps is deferred.
- No automatic "is this the same task from email/quick add?" merging (FR-006 is its own slice). Re-read's "already a task" mark only covers tasks made from the same meeting.
- No writing back to Wispr (its MCP server is read-only) and no messages to the people named.
- No changes to `ai-sort` or to the waiting-for rule on the sync path. Meeting tasks go through a dedicated definer function.
- No golden-set run in CI. It is a manual script against the live model.

## Implementation Approach

The pipeline is **saved meeting note → AI extraction → import**, all on Supabase.

- `wispr-auth` handles OAuth: the owner starts sign-in, and Wispr redirects to the function's callback.
- `meeting-notes` handles three kinds of call: the cron sweep, owner "process this pasted note now" calls, and owner "re-read" calls.
- Tokens live in a schema the app cannot read. Only a status line reaches the device, through `owner_settings`.
- Wispr access sits behind a small `WisprClient` interface, and Claude behind the existing `deps` injection, so every function is tested with fakes.
- Task creation is one SQL transaction keyed by the meeting note, so a retried or concurrent run cannot create duplicates.

## Critical Implementation Details

- **Timing & lifecycle.**
  - A meeting is eligible when it ended ≥ 20 min ago and has a summary (`share_link` present).
  - It is ledgered (an inserted `meeting_notes` row, unique `(owner_id, wispr_meeting_id)`) **before** extraction, so the stored summary is the saved capture.
  - Each run handles at most 5 extractions to stay inside the 150 s wall clock.
  - The search window is `since = max(connected_at, last_checked_through − 2 h)`, so a meeting missed by one run is caught by the next.
- **State sequencing.**
  - On refresh, persist a rotated refresh token **before** calling any MCP tool. If a later step fails, the old token may already be spent.
  - An `invalid_grant` sets status `expired` and writes a failed `job_runs` row. It never deletes the stored client registration, so Reconnect reuses it.
- **Security.**
  - The OAuth `state` row (PKCE verifier, return origin) is single-use and expires after 10 min.
  - The callback redirects only to origins in `KAIROS_APP_ORIGINS` (production domain, `localhost:8081`). Anything else gets a plain error page, never an open redirect.
  - Meeting text is passed to Claude as data. The system prompt repeats the `read-calendar` rule.

---

## Phase 1: Wispr connection

### Overview

Confirm the live MCP contract, then let the owner connect and reconnect Wispr Flow from the Account screen, with tokens held server-side only.

### Changes Required:

#### 1. Live contract check (spike)

**File**: `context/changes/meeting-action-items/wispr-contract.md` (new), plus `supabase/functions/meeting-notes/fixtures/*.json` (anonymised)

**Intent**: Before building on third-party descriptions, connect once with a throwaway local script and record the facts the rest of the plan depends on.

**Contract**: Record:
- the real server URL and the OAuth discovery and registration endpoints
- whether refresh tokens rotate, and the token lifetimes
- the `tools/list` output: names and input schemas for search, get-meeting and participants
- one anonymised `search_meetings`, `get_meeting` and participants reply each, saved as fixtures
- whether the owner's account sign-in method can authorise

If a tool name or shape differs from the plan, update this plan's `WisprClient` contract before Phase 2.

#### 2. Token store and status

**File**: `supabase/migrations/20261229090000_wispr_connection.sql` (new)

**Intent**: Keep OAuth secrets where the app cannot read them, and give the device a status it can show.

**Contract**:
- New schema `integrations` with no grants to `anon`/`authenticated`.
- `integrations.wispr_clients (owner_id pk, client_id, client_secret null, registered_redirect_uri, created_at)`.
- `integrations.wispr_tokens (owner_id pk, access_token, refresh_token, expires_at, updated_at)`.
- `integrations.oauth_states (state pk, owner_id, code_verifier, return_origin, expires_at)`.
- New columns on `owner_settings`, server-written and owner-readable: `wispr_status text check in ('connected','expired') null`, `wispr_connected_at timestamptz`, `wispr_checked_at timestamptz`, `wispr_checked_through timestamptz`.
- Exclude them from the owner's writable sync fields, the same way other server-written columns are handled.
- pgTAP: `authenticated` cannot select from `integrations.*`, and the owner can read but not write the new settings columns.

#### 3. Wispr client and OAuth helpers

**File**: `supabase/functions/_shared/wispr.ts` (new), `supabase/functions/_shared/wispr_test.ts` (new)

**Intent**: One module owns OAuth (discovery, DCR, PKCE, code exchange, refresh) and MCP calls, so the rest of the code sees a typed interface.

**Contract**:
- `type WisprClient = { searchMeetings(q: {since: string; until?: string; cursor?: string}): Promise<{meetings: WisprMeetingRef[]; nextCursor?: string}>; getMeeting(id: string): Promise<WisprMeeting>; participants(id: string): Promise<WisprParticipant[]> }`.
- `WisprMeeting` carries `id, title, startedAt, endedAt, summary, notes, shareLink`. `WisprParticipant` carries `name, relationship`.
- `connectWispr(db, owner, fetch)` returns a `WisprClient`. It refreshes the access token when it expires within 2 minutes and persists the rotated token first. It throws `WisprAuthExpired` on `invalid_grant` or a 401 after refresh, and `ProviderError` on other failures.
- Use `npm:@modelcontextprotocol/sdk` (client and auth helpers) if it runs under the repo's Deno. Otherwise call JSON-RPC over Streamable HTTP directly. Check the SDK's current docs and do not write either from memory.
- Tests cover refresh-before-expiry, persisting a rotated token, expiry mapping and pagination, using a fake `fetch` and the Phase 1 fixtures.

#### 4. `wispr-auth` function

**File**: `supabase/functions/wispr-auth/index.ts`, `supabase/functions/wispr-auth/auth.ts`, `supabase/functions/wispr-auth/auth_test.ts` (new); `supabase/config.jsonc` (`verify_jwt: false`); `package.json` `test:functions` check list

**Intent**: Start sign-in for the signed-in owner, and complete it when Wispr redirects back.

**Contract**:
- `POST` with the owner's JWT and body `{returnOrigin}`. It validates the origin against `KAIROS_APP_ORIGINS`, reuses or creates the DCR client (redirect URI = `${SUPABASE_URL}/functions/v1/wispr-auth`), stores the state and PKCE verifier, and returns `{authorizeUrl}`.
- `GET ?code&state` (Wispr's redirect, no JWT): it consumes the state row, exchanges the code, upserts tokens, and sets `wispr_status='connected'`. It sets `wispr_connected_at=now()` only on the first connect; a reconnect keeps it, so no meetings from the gap are skipped. Then it redirects `302` to `${returnOrigin}/account?wispr=connected`. On error it redirects to `?wispr=failed`.
- `DELETE` with the owner's JWT (Disconnect) deletes the tokens and clears the status.
- New env var `KAIROS_APP_ORIGINS`, documented in `supabase/functions/.env.example` if present and in `context/foundation/infrastructure.md` § Operational story → Secrets.

#### 5. Account screen section

**File**: `src/components/wispr-connection.tsx` (new), `src/app/account.tsx`, `src/lib/settings.ts` (status fields), `src/lib/ai-api.ts` or a new `src/lib/wispr-api.ts`

**Intent**: Connect, Reconnect and Disconnect, plus a status line, with the `?wispr=` result shown once after the redirect.

**Contract**:
- Status texts: "Not connected" · "Connected · checked HH:MM" · "Sign-in expired · Reconnect".
- Connect opens `authorizeUrl` in the same window on the web build (Home Screen app). Check the Expo SDK 58 docs for `expo-web-browser` / `Linking` on web versus native.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- DB tests pass, including the new grants checks: `npm run test:db`
- Function tests pass (`wispr` and `wispr-auth`): `npm run test:functions`
- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- `wispr-contract.md` is filled in from a live connection, and fixtures are saved and anonymised
- On the deployed web app on the iPhone, Connect → Wispr sign-in → back on Account showing "Connected"
- Disconnect, then Connect again, works. A tampered `state` or a foreign return origin shows an error, not a redirect

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Meeting import pipeline

### Overview

Store meeting notes, extract action items with Claude, and create tasks and waiting-for tasks server-side on a 10-minute schedule, with retries, a fallback task and job health.

### Changes Required:

#### 1. Meeting notes, task source columns, import function

**File**: `supabase/migrations/20261229100000_meeting_notes.sql` (new)

**Intent**: Give meetings a durable home (the saved capture), link tasks to them, and create tasks in one idempotent transaction that is allowed to set waiting-for.

**Contract**:
- `public.meeting_notes`:
  - `id uuid pk` (device-generated for pastes), `owner_id`
  - `origin text check in ('wispr','paste')`, `wispr_meeting_id text null`
  - `title`, `started_at`, `ended_at null`, `attendees jsonb` (`[{name, relationship}]`, no emails), `summary text` (≤ 200 kB check), `share_link null`
  - `status text check in ('pending','done','failed') default 'pending'`, `attempts int default 0`, `next_attempt_at timestamptz`, `last_error text null`, `processed_at null`
  - `field_edited_at jsonb`, `field_source jsonb`, `created_at`, `updated_at`
  - unique `(owner_id, wispr_meeting_id)`
- RLS: owner select, plus owner insert and update via `apply_changes` only, for paste rows' owner fields (`title, started_at, summary, origin='paste'`). Status columns are server-only.
- `public.tasks`: add `meeting_note_id uuid null references meeting_notes on delete set null` and `source_quote text null` (≤ 500 chars). Both are owner-settable through `apply_task_change` (Phase 4 creates tasks with them) and are added to the sync column lists.
- Replace `sync.default_follow_up(p_due date)` with `sync.default_follow_up(p_due date, p_owner uuid default auth.uid())`. Existing callers are unchanged, and the grant adds `service_role`.
- `public.import_meeting_tasks(p_owner uuid, p_meeting_note uuid, p_items jsonb, p_model text) returns int`, security definer, `service_role` only. In one transaction it:
  1. locks the meeting note row and returns 0 if `status='done'`
  2. inserts one task per item: `title`, `raw_input = quote`, `source_quote`, `meeting_note_id`, `captured_at = now()`, `due_date` if given, and for `owner='other'` sets `waiting_for` and `follow_up_on = sync.default_follow_up(due, p_owner)`. Every set field is stamped `field_source='ai'`
  3. writes `ai_changes` rows sharing `batch_id = p_meeting_note`:
     - one `applied` row with `field='created'`, `before=null` and `after={title, due_date, waiting_for}`, for every task
     - plus a `suggested` row with `field='keep'` when `confidence < 0.67`
     - plus a `suggested` row with `field='waiting_for'` (`before=null`, `after=` first candidate name or null) for `owner='unclear'`
  4. sets the note to `status='done'` and `processed_at=now()`
- `public.fail_meeting_note(p_owner, p_meeting_note, p_error) returns boolean`: increments attempts and sets `next_attempt_at = now() + 10 min`. At 3 attempts it sets `status='failed'` and inserts the fallback task "Go through action items: <title> (<d Mon>)" with `due_date = owner today`, the link and a `created` `ai_changes` row, then returns true.
- `public.claim_meeting_notes(p_owner, p_limit)`: pending notes whose `next_attempt_at` is null or past, oldest first, claimed for 3 min, the same pattern as `claim_ai_sort`.
- pgTAP:
  - RLS and grants
  - an import is idempotent when called twice
  - waiting-for and follow-up are set for `other` (+3 days, or the due date when earlier)
  - `keep` and `waiting_for` suggestions appear when expected
  - the fallback appears at the third failure and not before
  - the owner cannot write status columns

#### 2. Extraction

**File**: `supabase/functions/meeting-notes/extract.ts`, `supabase/functions/meeting-notes/extract_test.ts` (new)

**Intent**: Turn a meeting's summary, notes and attendees into action items with an owner class, people, an optional due date and a confidence score. It is pure, apart from the injected Claude client.

**Contract**:
- `extractItems(deps, {title, meetingDate, attendees, summary, notes, knownPeople}) → ExtractedItem[]`, where `ExtractedItem = {title: string; quote: string; owner: 'me'|'other'|'unclear'; people: string[]; dueDate: string|null; confidence: number}`.
- Relative dates ("by Friday") resolve against `meetingDate`. Names are normalised to an existing `knownPeople` spelling (current `waiting_for` values) when the first or full name matches case-insensitively. `waiting_for` is trimmed to 80 chars.
- `owner='other'` requires exactly one person; several or none mean `unclear`.
- A refusal or empty parse is a **failure** (it feeds `fail_meeting_note`), not "no items". A meeting with genuinely zero items returns `[]`, which the schema distinguishes with a required `items` array and a `has_action_items` boolean.
- Tests use the Phase 1 fixtures and a fake client: me/other/unclear mapping, date resolution, known-people normalisation, refusal → failure, prompt injection text in notes treated as data.

#### 3. `meeting-notes` function (sweep)

**File**: `supabase/functions/meeting-notes/index.ts`, `supabase/functions/meeting-notes/sweep.ts`, `supabase/functions/meeting-notes/sweep_test.ts` (new); `supabase/config.jsonc`; `package.json` `test:functions`

**Intent**: The scheduled worker: find new settled Wispr meetings, ledger them, extract, import, and record the run.

**Contract**:
- `POST` with the `x-kairos-cron` secret runs the sweep for each owner. It is also callable with an owner JWT and body `{process: meetingNoteId}` (Phase 4). The handler for `{reread}` comes in Phase 4.
- Sweep, per owner:
  1. If `wispr_status='connected'`, `connectWispr`, then `searchMeetings({since})` with paging. For each meeting with `endedAt ≥ wispr_connected_at`, `endedAt ≤ now − 20 min`, a summary present and not yet ledgered: `getMeeting` + `participants`, then insert a `meeting_notes` row (`pending`). Update `wispr_checked_at` and `wispr_checked_through`.
  2. `claim_meeting_notes(owner, 5)`. For each: `extractItems`, then `import_meeting_tasks`. On failure, `fail_meeting_note`.
  3. Insert a `job_runs` row `meeting-notes`:
     - `ok` (detail "not connected" or "n meetings, m tasks")
     - `failed` when the Wispr sign-in expired (`wispr_status='expired'`, detail "Wispr sign-in expired"), on Wispr errors other than a single transient one, or when a fallback task was created
- Pasted notes (`origin='paste'`, `pending`) are processed by step 2 even when Wispr is not connected.

#### 4. Schedule and job health

**File**: `supabase/migrations/20261229110000_meeting_notes_job.sql` (new); `src/lib/job-health.ts`

**Intent**: Run the sweep every 10 minutes and warn when it fails or stops.

**Contract**:
- `jobs.meeting_notes_sweep()` reads Vault `kairos_meeting_notes_url` and `kairos_cron_secret`, and calls `net.http_post`. Missing secrets write a failed `job_runs` row, the same as `jobs.ai_sort_sweep`.
- `cron.schedule('meeting-notes', '*/10 * * * *', …)`.
- `JOBS` gets `{ name: 'meeting-notes', label: 'Meeting notes', intervalMs: 10 * MINUTE_MS, graceMs: 30 * MINUTE_MS }`.
- Production setup step: add the Vault secret `kairos_meeting_notes_url` (record it in the change's production checklist).

#### 5. Golden set

**File**: `ops/golden/meetings/README.md` + one synthetic `example.json` (committed); real cases in `ops/golden/meetings/private/` (gitignored); `supabase/functions/meeting-notes/golden.ts`; `package.json` script `eval:meetings`

**Intent**: Check extraction quality on ~10 real, anonymised meetings against the live model before shipping and after prompt changes.

**Contract**:
- Each case is `{input: {title, meetingDate, attendees, summary, notes}, expected: [{title_contains, owner, person?, dueDate?}]}`.
- The script prints per-case matches for owner class, person and date, plus a total score. It needs `ANTHROPIC_API_KEY` in the local env and never runs in CI.

### Success Criteria:

#### Automated Verification:

- Migrations apply cleanly: `npm run db:reset`
- DB tests pass (import idempotency, waiting-for/follow-up, suggestions, fallback at attempt 3, RLS): `npm run test:db`
- Function tests pass (extract, sweep, settle rule, connected-at cut-off, 5-per-run cap, expiry → failed run): `npm run test:functions`
- Unit tests pass (`JOBS` entry): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

#### Manual Verification:

- Golden set: `npm run eval:meetings` gets every owner class right on ≥ 9 of 10 cases, and the owner accepts the misses
- Production: a real Notetaker meeting with one item of the owner's and one of a colleague's becomes a task and a waiting-for task within ~30 min of ending, with no duplicates after later runs
- The job shows as healthy on the Scheduled jobs list. Revoking the token (Disconnect in Wispr's client list, or deleting the token row) shows "sign-in expired" and a failed job

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: In-app surfaces

### Overview

Show where meeting tasks came from, let the owner confirm or undo what the AI did, and give meetings a list and a card.

### Changes Required:

#### 1. `meeting_note` entity and task fields

**File**: `src/lib/meeting-notes.ts` (new), `src/lib/entities.ts`, `src/lib/sync-model.ts` (`EntityName`), `src/lib/tasks.ts`, server `apply_changes` dispatch (in the Phase 2 migration or a small follow-up migration)

**Intent**: Sync meeting notes to the device, and carry `meetingNoteId` and `sourceQuote` on tasks.

**Contract**:
- `MeetingNote = {id, origin, title, startedAt, attendees, summary, shareLink, status, processedAt}`.
- The device keeps every meeting note; there are a few hundred per year and fetch is incremental.
- Owner-writable fields are only those listed in Phase 2 §1.
- Jest covers `fromRow`/`create` and the overlay of a pending paste.

#### 2. Suggestion and undo handling for meeting rows

**File**: `src/lib/ai-changes.ts`, `src/lib/sync-engine.ts`, `src/components/ai-suggestions.tsx`, `src/components/task-row.tsx`, `src/app/ai-activity.tsx`

**Intent**: Make `created`, `keep` and the meeting `waiting_for` suggestion behave as the owner chose.

**Contract**:
- `created` (applied): `canUndo` is true while the task is live. Undo soft-deletes the task as an owner change and marks the row `undone`. AI activity lists it as "Created from Weekly sync".
- `keep` (suggested): the chip "From meeting · keep?" has **Keep** (status `accepted`, task untouched) and **Delete** (owner soft-delete of the task, status `accepted`). Dismissing the chip means Keep. `suggestionFresh` treats `keep` as fresh while the task is live.
- `waiting_for` (suggested, from a meeting): the chip reads "Waiting for Anna?" or "Someone else's?" when there is no candidate. Accepting opens the existing waiting-for field with the candidate prefilled, and saves with `waitingFields(person, today, due)`, the manual follow-up rule.
- The row marker "✦ AI suggests" covers these. Jest covers each `canUndo`/`suggestionFresh`/accept path.

#### 3. Task source section

**File**: `src/components/task-source.tsx` (new), `src/components/task-screen.tsx`

**Intent**: On a meeting task, show "From: Weekly sync · 20 Dec", the quote, and a link to the meeting card.

**Contract**: Rendered only when `meetingNoteId` is set. The quote is shown as text, never as HTML.

#### 4. Meeting notes list and card

**File**: `src/app/meeting-notes/index.tsx`, `src/app/meeting-notes/[id].tsx` (new); a link from `src/app/account.tsx` and the main menu, wherever Waiting lives

**Intent**: Let the owner see every imported or pasted meeting and what came from it.

**Contract**:
- The list shows title, date, task count and status (pending · done · couldn't read). The card shows the summary, attendees, "Open in Wispr" (`shareLink`) and the tasks made from it.
- The Re-read button is a placeholder until Phase 4.

### Success Criteria:

#### Automated Verification:

- Unit tests pass (entity, undo-created, keep, waiting-for accept): `npm test`
- DB tests pass (owner writes to `meeting_notes` limited to paste fields): `npm run test:db`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- On `npm run web` with seeded meeting tasks: source section, Keep/Delete, "Waiting for Anna?" accept (follow-up shown per the manual rule) and Undo in AI activity all behave as described
- On the iPhone after deploy, a real meeting's tasks show their source and link to the card

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Paste notes and Re-read

### Overview

Add the fallback for meetings Wispr didn't record (or while it's disconnected), and the owner-driven Re-read for late additions.

### Changes Required:

#### 1. Paste notes

**File**: `src/app/meeting-notes/new.tsx` (new), `src/components/capture-bar.tsx` ("From meeting notes" entry), `src/lib/sync-engine.ts`, `src/lib/sync-api.ts`

**Intent**: Pasted notes are saved like any capture, then processed.

**Contract**:
- Fields: title (optional, default "Meeting notes"), date (default today) and text (required, ≤ 200 kB).
- Save queues a `meeting_note` change (`origin='paste'`) and returns at once.
- After the server confirms it, the device fires `meeting-notes` `{process: id}` and forgets it (the same shape as `requestSort`). The 10-minute sweep picks it up otherwise.
- The Account banner "Wispr disconnected · Reconnect" links here as an alternative.

#### 2. Re-read

**File**: `supabase/functions/meeting-notes/reread.ts` + test; `src/components/reread-sheet.tsx` (new); `src/app/meeting-notes/[id].tsx`

**Intent**: Show freshly extracted items for a meeting, mark the ones already made, and create only the ones the owner ticks.

**Contract**:
- `POST {reread: id}` with the owner's JWT.
  - For a Wispr meeting, it fetches the latest summary from Wispr when connected and updates the stored summary; otherwise it uses the stored one.
  - It extracts, then returns `{items: (ExtractedItem & {existingTaskId: string|null})[]}`. It creates nothing.
  - `existingTaskId` comes from the model, given the titles and quotes of live tasks from that meeting, and is display-only.
- The sheet greys out the existing items and leaves the others unticked. Add creates owner-sourced tasks through the normal outbox, with `meetingNoteId`, `sourceQuote` and, for `other`, `waitingFields(person, today, due)`. These are the owner's choices, so they create no `ai_changes` rows.

### Success Criteria:

#### Automated Verification:

- Function tests pass (re-read returns and creates nothing, existing-task marking, owner JWT required): `npm run test:functions`
- Unit tests pass (paste queued offline, process request after confirm, re-read add builds waiting-for fields): `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Paste notes while offline on the iPhone. They appear as pending, and once back online their tasks are created within a minute
- Re-read a real meeting after adding an item in Wispr. Only the new item is unticked and not greyed, and adding it creates one task
- End to end over a normal workday: every action item from Notetaker meetings becomes a task without typing (the PRD primary criterion, started here and confirmed over 2 weeks)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- Deno, with a fake `fetch`/Wispr and a fake Claude:
  - token refresh, rotation persistence and expiry mapping
  - the settle rule (19 vs 21 min after end), the connected-at cut-off (a meeting ending 1 min before connecting is skipped) and the 5-per-run cap
  - extraction mapping me/other/unclear (one named person → other; "we" / two names → unclear), relative dates against the meeting date, known-people normalisation
  - a refusal counted as a failure, zero real items treated as success
- Jest: the `meeting_note` entity, undo of `created`, Keep/Delete, the waiting-for accept follow-up rule, paste queueing and re-read add.

### Integration Tests:

- pgTAP:
  - `import_meeting_tasks` called twice creates tasks once
  - `other` gets `waiting_for` with follow-up `least(+3, due)` in the owner's time zone
  - `keep` below 0.67 only; `unclear` gets a `waiting_for` suggestion
  - `fail_meeting_note` creates the fallback only at attempt 3
  - RLS on `meeting_notes` and the new task columns; `integrations` unreadable by `authenticated`
- Golden set (manual script) against the live model.

### Manual Testing Steps:

1. Connect Wispr from the iPhone Home Screen app, then confirm "Connected".
2. Hold a short Notetaker meeting with "I'll send the agenda tomorrow", "Tom will check pricing by Friday" and "we should book a room". After ~30 min expect: the owner's task due tomorrow; waiting-for Tom with follow-up per the rule; the owner's "book a room" task with "Someone else's?"; each showing its source.
3. Wait for two more sweeps and confirm there are no duplicates.
4. Undo one created task in AI activity; it disappears.
5. Disconnect in Wispr, wait one run, then confirm the job warning and "Sign-in expired". Reconnect.
6. Paste notes offline, go online, and confirm the tasks are created.

## Performance Considerations

- 144 sweeps a day ≈ 4.3k Edge Function invocations a month, plus ai-sort calls for the new tasks. Well inside Free's 500k.
- Summaries are a few KB each, so the database grows by about 1–2 MB a year. Device fetch is incremental by `updated_at`, so egress stays negligible.
- At most 5 extractions per run, each an 8 s-timeout Haiku call, keeps a run well under 150 s. A backlog drains over the following runs.

## Migration Notes

- All changes are additive. `sync.default_follow_up` keeps its old call shape through a defaulted parameter.
- Production setup: set the `KAIROS_APP_ORIGINS` function secret and the Vault `kairos_meeting_notes_url`, and deploy the `wispr-auth` and `meeting-notes` functions.
- Docs to update when this lands:
  - PRD Open Question 3 → resolved (Wispr Flow MCP)
  - roadmap S-12 unknown resolved
  - the infrastructure Operational story (new secret, Wispr as a fourth system)

## References

- Roadmap: `context/foundation/roadmap.md` § S-12
- Closest function: `supabase/functions/read-calendar/` (`read.ts`, `read_test.ts`)
- Cron + definer pattern: `supabase/migrations/20261217120000_ai_sort.sql:29-121`
- Waiting-for rules: `supabase/migrations/20261228090000_waiting_for.sql:70-157`, `src/lib/waiting.ts:25-98`
- Suggestions and undo: `src/lib/ai-changes.ts:153-185`, `src/lib/sync-engine.ts:829-869`
- Wispr MCP: https://docs.wisprflow.ai/articles/4759919286-how-to-connect-wispr-flow-to-claude-chatgpt-and-other-ai-tools-mcp ; https://www.scalekit.com/blog/wispr-flow-mcp-vs-api ; https://composio.dev/toolkits/wispr_flow_mcp.md

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Wispr connection

#### Automated

- [x] 1.1 Migration applies cleanly: `npm run db:reset` — edaf964
- [x] 1.2 DB tests pass, including the new grants checks: `npm run test:db` — edaf964
- [x] 1.3 Function tests pass (`wispr` and `wispr-auth`): `npm run test:functions` — edaf964
- [x] 1.4 Unit tests pass: `npm test` — edaf964
- [x] 1.5 Type checking passes: `npm run typecheck` — edaf964
- [x] 1.6 Linting passes: `npx expo lint` — edaf964

#### Manual

- [x] 1.7 `wispr-contract.md` is filled in from a live connection, and fixtures are saved and anonymised — edaf964
- [x] 1.8 On the deployed web app on the iPhone, Connect → Wispr sign-in → back on Account showing "Connected" — edaf964
- [x] 1.9 Disconnect, then Connect again, works; a tampered state or a foreign return origin shows an error — edaf964

### Phase 2: Meeting import pipeline

#### Automated

- [x] 2.1 Migrations apply cleanly: `npm run db:reset` — 8d94cbe
- [x] 2.2 DB tests pass (import idempotency, waiting-for/follow-up, suggestions, fallback at attempt 3, RLS): `npm run test:db` — 8d94cbe
- [x] 2.3 Function tests pass (extract, sweep, settle rule, connected-at cut-off, 5-per-run cap, expiry → failed run): `npm run test:functions` — 8d94cbe
- [x] 2.4 Unit tests pass (`JOBS` entry): `npm test` — 8d94cbe
- [x] 2.5 Type checking passes: `npm run typecheck` — 8d94cbe
- [x] 2.6 Linting passes: `npx expo lint` — 8d94cbe

#### Manual

- [x] 2.7 Golden set: `npm run eval:meetings` gets every owner class right on ≥ 9 of 10 cases — 8d94cbe
- [x] 2.8 Production: a real meeting becomes a task and a waiting-for task within ~30 min, with no duplicates after later runs — 8d94cbe
- [x] 2.9 The job shows as healthy; a revoked token shows "sign-in expired" and a failed job — 8d94cbe

### Phase 3: In-app surfaces

#### Automated

- [x] 3.1 Unit tests pass (entity, undo-created, keep, waiting-for accept): `npm test` — f863cac
- [x] 3.2 DB tests pass (owner writes to `meeting_notes` limited to paste fields): `npm run test:db` — f863cac
- [x] 3.3 Type checking passes: `npm run typecheck` — f863cac
- [x] 3.4 Linting passes: `npx expo lint` — f863cac
- [x] 3.5 Web build succeeds: `npm run build:web` — f863cac

#### Manual

- [x] 3.6 On `npm run web`: source section, Keep/Delete, "Waiting for Anna?" accept and Undo in AI activity all behave as described — f863cac
- [x] 3.7 On the iPhone after deploy, a real meeting's tasks show their source and link to the card — f863cac

### Phase 4: Paste notes and Re-read

#### Automated

- [x] 4.1 Function tests pass (re-read returns and creates nothing, existing-task marking, owner JWT required): `npm run test:functions` — b3da4af
- [x] 4.2 Unit tests pass (paste queued offline, process request after confirm, re-read add builds waiting-for fields): `npm test` — b3da4af
- [x] 4.3 Type checking passes: `npm run typecheck` — b3da4af
- [x] 4.4 Linting passes: `npx expo lint` — b3da4af
- [x] 4.5 Web build succeeds: `npm run build:web` — b3da4af

#### Manual

- [x] 4.6 Pasted notes offline on the iPhone become tasks within a minute of being back online — b3da4af
- [x] 4.7 Re-read a real meeting after adding an item in Wispr: only the new item is offered, and adding it creates one task — b3da4af
- [x] 4.8 End to end over a normal workday: every Notetaker action item becomes a task without typing — b3da4af
