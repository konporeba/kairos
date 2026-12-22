<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: AI tool access (S-18)

- **Plan**: context/changes/ai-tool-access/plan.md
- **Scope**: All 4 phases (full plan)
- **Date**: 2026-12-22
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 5 warnings, 5 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

Automated checks on the final branch, after a clean `db:reset`, all pass:

| Check | Result |
|---|---|
| `test:db` | 840 tests |
| `test:functions` | 204 |
| `npm test` | 780 |
| lint | clean |
| typecheck | 0 errors |
| `build:web` | OK |

The owner confirmed every manual item.

## Findings

### F1 — A tool can nest or loop subtasks, which hides tasks

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270113090000_agent_access.sql:140-146
- **Detail**:
  - `sync.agent_check_refs` checks only that a new parent belongs to the owner, is live and is not the task itself.
  - So a tool can set A.parent = B and then B.parent = A. Each task then has a live parent, and neither shows as a top-level card (`parentCards`, src/lib/views.ts).
  - A tool can also make grandchildren, but subtasks are one level only, and delete cascades only one level.
  - This breaks the "no task silently hidden" guardrail.
- **Fix**: In `agent_check_refs`, also refuse a parent that itself has a live parent, and refuse to give a parent to a task that has live subtasks. Add pgTAP cases for both.
  - Strength: Matches the one-level model the app assumes (20261215230000_subtasks_checklists.sql) and closes both the loop and the nesting.
  - Tradeoff: A tool that wants to move a subtree has to flatten it first. The error message should say so.
  - Confidence: HIGH — the code was read and the gap confirmed.
  - Blind spot: The app's own sync path may have the same gap, but that predates this branch.
- **Decision**: FIXED — agent_check_refs refuses a parent that is a subtask and a task with live subtasks becoming one; 2 pgTAP cases.

### F2 — Deleting a parent and its subtask in one call fails

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270113090000_agent_access.sql:290-295, 355-370
- **Detail**:
  - Take `delete_tasks([parent, child])`. Deleting the parent already deletes the child.
  - The child's own lookup filters `deleted_at is null`, so it raises `no such task` and the whole call rolls back.
  - Agents will do this often, because `get_task` lists the subtasks.
  - Nothing is lost, but the tool gets a misleading error.
- **Fix**: When the op is delete and the task was already deleted in this batch, add it to `skipped` with the reason "deleted with its parent" instead of raising. Add a pgTAP case.
- **Decision**: FIXED — a delete of a task already deleted with its parent in the same call is skipped ("deleted with its parent"); pgTAP case.

### F3 — The app's AI threshold learning counts the tools' changes as AI changes

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261219120000_ai_sort_review_fixes.sql:345-352 (`adjust_ai_thresholds`, interacts with this branch's agent rows)
- **Detail**:
  - The query for the "last 20 auto-applied changes" filters only on `field` and `kind = 'applied'`.
  - Rows written by the tools for `list_id`, `tag_ids`, `important` and `urgent` therefore enter the FR-007 learning.
  - So when the owner edits a field after a tool changed it, that counts as correcting the AI and raises its confidence bar.
  - Tool rows also push real AI rows out of the 20-row window.
- **Fix**: In a new migration, add `and a.client_id is null` to that subquery, plus a pgTAP case showing that agent rows are ignored.
- **Decision**: FIXED — migration 20270115090000_agent_threshold_filter.sql leaves tool rows (client_id set) out of adjust_ai_thresholds; agent_threshold_filter.test.sql.

### F4 — The consent screen hides where the token goes, and the redirect is unchecked

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/oauth-consent.ts:17-39, 68-71; src/app/oauth/consent.tsx:28, 66-80
- **Detail**:
  - Dynamic registration is on, so anyone can register a client named "Claude Code".
  - The screen shows only the client's own name and its optional `uri`, not the `redirect_uri`. The plan said "client name/redirect".
  - `returnToTool` passes Supabase's `redirect_url` to `location.assign` without a check. For a tool that was already allowed, it does so without any tap.
  - It is not confirmed that Supabase refuses `javascript:`/`data:` redirect URIs for dynamically registered clients.
- **Fix**: Show the redirect host prominently, labelled "Sends access to: <host>". In `returnToTool`, allow only `https:`, `http://localhost` / `http://127.0.0.1`, or a custom app scheme, and never `javascript:`, `data:` or `vbscript:`. Add unit tests.
  - Strength: Gives the owner the one fact that tells a real tool from a phishing link, and removes any chance of script running on the Kairos origin.
  - Tradeoff: A small UI change and a few lines of checks. A legitimate tool on an unusual scheme would need adding to the list.
  - Confidence: HIGH — the details include `redirect_uri` (auth-js types).
  - Blind spot: Whether Supabase already validates the scheme at registration.
- **Decision**: FIXED — consent screen shows "Sends access to: <host>"; returnToTool follows only https, local http or app schemes (refuses javascript:/data:/…); unit tests.

### F5 — The 50-task cap counts the tasks requested, not the tasks changed

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/migrations/20270113090000_agent_access.sql:242
- **Detail**:
  - The plan says "at most 50 tasks changed per call".
  - The cap counts the distinct requested ids. Subtasks deleted with their parent and repeat copies are not counted.
  - Every change is still logged and undoable, so the risk is low.
- **Fix**: Record this in the plan's Progress notes as an accepted reading: 50 tasks requested, with their subtasks following them.
- **Decision**: FIXED — recorded as an accepted reading under "Deviations from the plan" in change.md.

### F6 — Some planned tests and README steps are missing

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/tests/agent_access.test.sql, supabase/functions/kairos-mcp/*_test.ts, supabase/README.md
- **Detail**:
  - No pgTAP test that complete stops a running timer (the code is there).
  - No Deno tests that an AI-sort failure after create is swallowed, or for the 401 path in `index.ts`.
  - `repeat_test.ts` has no monthly-by-day case and does not share fixtures with `recurrence.test.ts`.
  - The README lacks the `functions serve kairos-mcp` and `claude mcp add --transport http …` steps.
- **Fix**: Add the 4 tests and the 2 README lines.
- **Decision**: FIXED — tests for timer stop (with 4 h cap), monthly repeats, background sort failure (new kairos-mcp/background.ts); README MCP-client steps. The 401-path test was left out (needs Deno.serve).

### F7 — The client-name lookup runs on every request, and its fallback overwrites the stored name

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/kairos-mcp/index.ts:121-128, 156-159; agent_access.sql:384-386
- **Detail**:
  - The admin `getClient` runs on every MCP request, including initialize, tools/list and reads. The name is only needed for writes.
  - If the lookup fails, "AI tool" overwrites the tool's real name in `agent_clients` and labels that batch "AI tool".
  - There is also no top-level try/catch around `handler.fetch`, unlike sibling functions.
- **Fix**: Look the name up lazily inside `apply`. On conflict, keep the stored name when the new one is the fallback. Wrap the handler in try/catch, returning 500 with a plain message.
- **Decision**: FIXED — client name looked up only on writes; a failed lookup keeps the stored name (pgTAP case); try/catch around handler.fetch.

### F8 — The token guard is unproven on the hosted project

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/migrations/20270113090000_agent_access.sql:81-82
- **Detail**:
  - The guard relies on `alter role authenticator set pgrst.db_pre_request` taking effect in hosted PostgREST.
  - pgTAP checks the role setting, not PostgREST's behaviour.
  - If hosted PostgREST ignored the hook, RLS would still cover the tables, but security-definer RPCs granted to `authenticated` would accept tool tokens.
- **Fix**: Add to change.md's Production notes: after the hosted push, call PostgREST `/rest/v1/tasks` and `/rest/v1/rpc/apply_changes` with a real tool token and expect 403 / 42501.
- **Decision**: FIXED — post-push token-guard check added to change.md Production notes.

### F9 — Small drifts from the plan that were never recorded

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/app/ai-activity.tsx (undo), agent_access.sql:206, supabase/config.jsonc, kairos-mcp/repeat.ts:3-5
- **Detail**:
  - Undo all reuses the old note, so the planned "Undid 12 · 2 changed since" count is not shown, and agent cards are always expanded.
  - `skipped` entries carry `op` rather than `field`.
  - The local `site_url` moved to `http://localhost:8081`.
  - Subtasks of a repeat copy are copied by `sync.copy_missing_subtasks`, not by `repeat.ts`.
  - All of these work.
- **Fix**: Show the undone count in the Undo all message. Note the other three in change.md as deviations.
- **Decision**: FIXED — Undo all shows "Undid N · M changed since…" (undoNote + tests); the other drifts recorded in change.md.

### F10 — A device clock running ahead can future-date a tool's complete

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270113090000_agent_access.sql:318-327
- **Detail**:
  - On complete, `v_at = agent_stamp(...)` (at least the latest device stamp + 1 ms) becomes `completed_at` and the timer's `ended_at`.
  - If a device's clock ran ahead, both are future-dated and the logged time grows by the skew.
- **Fix**: Use `clock_timestamp()` for the `completed_at`/`ended_at` values, and keep `agent_stamp` only as the merge `edited_at`.
- **Decision**: FIXED — completed_at, timer ended_at, deleted_at and a repeat copy's captured_at use the server clock; the agent stamp stays the merge stamp; pgTAP case.

## Triage summary

- Fixed: F1–F10 (10)
- After the fixes, the checks were re-run from a clean `db:reset`; all pass:
  - `test:db`: 53 files, 848 tests
  - `test:functions`: 207
  - `npm test`: 784
  - lint: clean
  - typecheck: 0 errors
  - `build:web`: OK
