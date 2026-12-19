# AI Auto-Sort with Confidence (S-04) Implementation Plan

## Overview

Every new task is sorted by AI: Jev (TypeSafe AI's decision model) picks a list, tags and the
importance/urgency marks with a confidence score; Claude Haiku 5.5 writes keywords and corrects the
title. Confident decisions apply on their own, mid-confidence ones wait as one-tap suggestions, and
every AI change is logged with before/after values and can be undone (PRD FR-007, FR-008). While
typing, the capture bar previews Jev's sort live. This slice also builds the AI change log and undo
that chat (S-17) and AI tool access (S-18) reuse, and fixes review finding F5.

## Current State Analysis

- No Supabase Edge Functions, no `pg_cron`/`pg_net`, no AI provider exists yet. The only
  scheduled job is the Pi's nightly backup (`JOBS` in `src/lib/job-health.ts:21`).
- Generic sync (`public.apply_changes`, `src/lib/sync-model.ts`, `src/lib/entities.ts`) already carries
  a per-field `source` of `owner | ai`; the merge refuses an `ai` change over an `owner` field
  (`wins()` at `src/lib/sync-model.ts:63`; SQL in `sync.apply_task_change`, latest in
  `supabase/migrations/20261216120000_review_fixes.sql`). Fetch is incremental and keyset-paged;
  sends are batched (S-02 review fixes F2/F4).
- The capture parser writes `~list`, `#tag`, `!`-marks and dates as `owner` fields at capture, so the
  AI can never change what the owner typed.
- No change log, no undo of AI changes, no keywords field, no suggestions concept.
- Review finding F5 (open): when a merged date becomes empty, its time is cleared without checking
  who set the time, so an `ai` change clearing a date wipes an owner-set time.

## Desired End State

- Typing in the capture bar shows Jev's suggested list, tags and priority as chips after a short
  pause; tapping a chip drops it; saving never waits and works offline (no preview offline).
- Within ~2 s of a capture syncing, the task carries Jev's sort: fields at or above the auto band
  are applied (`source: ai`), mid-band fields show as suggestions with Accept/Dismiss, low ones are
  ignored. Claude has written keywords and corrected the title (original kept as "Captured as …").
- A 5-minute server job sorts anything missed (offline captures, provider outages), writes a
  `job_runs` row and is listed in `JOBS`.
- Each AI-set field on the task screen shows "AI · Undo"; an AI activity screen lists recent AI
  changes (before → after, Undo) and pending suggestions. Undo never clobbers a later edit.
- Thresholds start at the fixed bands and move with the owner's undos and confirmations.
- Existing tasks are sorted only when the owner taps "Sort with AI" (one task, or a whole list).
- F5 fixed on server and device.

Verify: pgTAP + unit tests pass; locally, captures get sorted with test keys; on the iPhone, the
manual checks of each phase.

### Key Discoveries:

- Jev API (docs.typesafe.ai, read 2026-12-15): `POST https://api.typesafe.ai/v1/systemone`, Bearer
  key; body `{ model, state, questions }`; a `choice` question returns `choice`, `confidence`
  (from the probabilities: (p_max − 1/n)/(1 − 1/n)) and `probabilities`; a `noul` question returns a
  0–1 probability (no confidence). Many questions per request. Output tokens free; input
  $0.042/M tokens. Not trained on customer input; hosted in the US; retention unspecified (ZDR only
  on the Custom plan). Site still says "early access". Pin `jev-1.14.0` (docs: pin when thresholds are
  tuned). Official SDKs are Python/npm; from Deno call it with `fetch`.
- Jev cannot write free text, so keywords and title correction need Claude (owner decision).
- `wins()` is the single device merge rule; any exception (the title fix, F5) must be mirrored in
  `sync.apply_task_change`, as every earlier merge rule was.
- AGENTS.md: AI keys only as Supabase function secrets, never `EXPO_PUBLIC_`; every scheduled job
  writes `job_runs` and is in `JOBS`; never call a function per keystroke (infrastructure.md) —
  the live preview must be debounced.

## What We're NOT Doing

- Description/notes correction (no notes field until S-15; the Claude prompt is built so S-15 can add it).
- Web research for tasks (S-28) and time estimates (S-19/S-20); they reuse this slice's Claude function later.
- Creating lists or tags: Jev only chooses among existing ones (Inbox when none fits).
- Sorting all existing tasks automatically: only new captures, plus "Sort with AI" on request.
- Learned per-owner models or fine-tuning: learning is threshold adjustment only.
- Changing dates by AI (dates stay the parser's/owner's; S-06 re-plans overdue tasks).

## Implementation Approach

Build the trust machinery first and test it without any AI (phase 1): the log, undo, the merge
exceptions and the activity screen, driven by fake AI changes. Then connect Jev and Claude behind
one server function (phase 2), then the review UI and learning (phase 3), and finally the live
preview (phase 4), which only reads.

All AI writes happen on the server, in one database call per task that both applies the fields
(merge rules unchanged: AI never over owner, except the title rule below) and writes the log rows,
so a field never changes without its log entry.

## Critical Implementation Details

**Title fix vs. "AI never overwrites the owner".** The owner chose automatic title correction. The
merge exception is narrow: an `ai` change to `title` wins over an `owner` title only while the title
is still exactly as captured (its edit stamp equals `captured_at`'s stamp). Once the owner edits the
title, the AI can never touch it again. Server and device must apply the same rule.

**Undo is an owner change, not a revert of history.** Undo sends an `owner` change restoring the
`before` value, only for fields whose current value still equals the logged `after`; otherwise the
field is skipped and the UI says it changed since. Undo also counts as a correction for learning.

**Live preview must not hammer the function.** Debounce ~600 ms after the last keystroke, at least
3 characters, abort the previous request, skip when offline or text unchanged. The saved task reuses
the preview's Jev answer when the text is unchanged (cache by text), so a capture costs one Jev call.

**Server-side writes have no user JWT in the sweep.** The function authenticates either the owner's
JWT (device-triggered) or a shared secret header (cron), then writes as the service role through a
SQL function that takes the owner id explicitly and checks the task belongs to that owner.

---

## Phase 1: AI change log and undo

### Overview

Database and device groundwork for AI writes, verified with simulated AI changes.

### Changes Required:

#### 1. Migration: keywords, AI log, suggestions, thresholds, merge rules

**File**: `supabase/migrations/<ts>_ai_change_log.sql`

**Intent**: Add what AI sorting writes and the rules it obeys, so phase 2 only has to call it.

**Contract**:
- `tasks.keywords text[] not null default '{}'` — a new task field (AI-written; owner may edit), in the
  `apply_task_change` allowed list, normalised like `tag_ids` but as trimmed, de-duplicated strings.
- `public.ai_changes` (RLS `owner_id = auth.uid()`): `id, owner_id, entity, row_id, field, before jsonb,
  after jsonb, confidence numeric null, model text, kind text check in ('applied','suggested'),
  status text check in ('active','undone','accepted','dismissed'), batch_id uuid, created_at,
  updated_at`, plus `field_edited_at/field_source` so it syncs as a generic entity. The owner may
  change only `status` through `apply_changes` (accept, dismiss, mark undone); inserts come only from
  the server function.
- `public.ai_thresholds` (RLS): one row per field group (`list`, `tags`, `important`, `urgent`,
  `title`, `keywords`) with `auto_at` (default 0.90) and `suggest_at` (default 0.67).
- `sync.apply_ai_sort(owner_id uuid, task_id uuid, fields jsonb, log jsonb)` — applies `fields` as one
  `ai` change through the task merge and inserts the log rows for the fields that actually won, in one
  transaction; checks the task belongs to `owner_id`. Executable by `service_role` only.
- Merge rule changes in `sync.apply_task_change`: (a) title exception above; (b) F5: when an `ai`
  change empties a date, the matching time is cleared only if its source is not `owner`.

#### 2. Device: keywords, merge mirror, ai_change entity

**Files**: `src/lib/tasks.ts`, `src/lib/sync-model.ts`, `src/lib/entities.ts`, new `src/lib/ai-changes.ts`

**Intent**: Keep the device's overlay identical to the server and sync the log for offline display.

**Contract**: `Task.keywords: string[]`; `wins()` (or the task entity's merge hook) gains the title
exception and F5 rule; new `aiChangeEntity` registered in `ENTITIES` (incremental fetch, keep active
and last 30 days); helpers `aiFieldsOf(taskId)` and `pendingSuggestions()`.

#### 3. Undo and accept/dismiss in the sync engine

**File**: `src/lib/sync-engine.ts`

**Intent**: One place that turns a log row into the right owner changes.

**Contract**: `undoAi(changeIds: string[])` → per field: if current value equals `after`, queue an
owner change to `before`, and mark the log row `undone`; else report "changed since".
`acceptSuggestion(id)` → owner change to the suggested value + status `accepted`;
`dismissSuggestion(id)` → status `dismissed`. All offline-safe (queued like any change).

#### 4. AI activity screen (skeleton)

**File**: `src/app/ai-activity.tsx` (linked from Account)

**Intent**: List pending suggestions, then recent AI changes (task title, field, before → after,
time, Undo), grouped by batch.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly after `npm run db:reset`
- pgTAP: RLS on `ai_changes`/`ai_thresholds`; `apply_ai_sort` logs only winning fields; title rule; F5; owner can only change `status`: `npm run test:db`
- Unit tests: device merge mirrors title rule and F5; undo skips changed fields; accept/dismiss: `npm test`
- Typecheck, lint and web build pass

#### Manual Verification:

- With simulated AI changes inserted locally, the activity screen lists them and Undo restores the before value
- An owner edit after an AI change makes Undo report "changed since" and leave the field alone
- Works the same on the iPhone after deploy

**Implementation Note**: pause for manual confirmation after this phase.

---

## Phase 2: Sorting function

### Overview

Connect Jev and Claude in one Supabase Edge Function, triggered after sync and by a 5-minute job.

### Changes Required:

#### 1. Edge function `ai-sort`

**File**: `supabase/functions/ai-sort/index.ts` (+ shared `supabase/functions/_shared/jev.ts`, `claude.ts`)

**Intent**: Sort the given tasks (or all unsorted ones for the sweep) and write results through `sync.apply_ai_sort`.

**Contract**:
- Input: `{ taskIds?: string[] }`; auth = owner JWT or `x-kairos-cron` secret. Skips tasks already
  sorted (`ai_sorted_at` set) unless `force` (used by "Sort with AI").
- Jev request per task (or batched): `state` = title + raw capture text + the owner's list names and
  tag names; questions: `list` (choice over lists + Inbox), one `noul` per tag, `important`
  (choice yes/no), `urgent` (choice yes/no: "someone is waiting on the owner"). Model pinned
  `jev-1.14.0`.
- Bands per field from `ai_thresholds`: ≥ `auto_at` → applied; ≥ `suggest_at` → logged as
  `suggested`; else nothing. For tags, the `noul` probability is the score.
- Claude (`claude-haiku-5-5`, JSON output): `{ title, keywords[] }` — fix spelling/case only, same
  language as the input, no added facts; title applied only if it differs and the title rule allows.
- Sets `tasks.ai_sorted_at` (new column, server-only) even when nothing applied; on provider error
  leaves it unset so the sweep retries (max 5 attempts, `ai_sort_attempts`).
- Secrets: `TYPESAFE_API_KEY`, `ANTHROPIC_API_KEY`, `KAIROS_CRON_SECRET` (function secrets; local
  values in `supabase/functions/.env`, gitignored). Timeouts 8 s per provider.

#### 2. Trigger after sync + sweep job

**Files**: `src/lib/sync-engine.ts`, `src/lib/ai-api.ts`, migration `<ts>_ai_sort_job.sql`, `src/lib/job-health.ts`

**Intent**: Sort within seconds when the app is open; never miss a task when it is not.

**Contract**: after `confirmSent` returns new task rows created by this device, call `ai-sort` with
their ids (fire-and-forget; failures ignored). Migration enables `pg_cron` + `pg_net` and schedules
`ai-sort-sweep` every 5 min (`net.http_post` with the cron secret); the function inserts a
`job_runs` row (`ok`/`failed`) each run. `JOBS` gains `{ name: 'ai-sort-sweep', intervalMs: 5 min,
graceMs: 30 min }`.

### Success Criteria:

#### Automated Verification:

- Function unit tests (Deno test) for band logic, Jev/Claude response parsing, title rule input, error → retry
- pgTAP: sweep schedule exists; `ai_sorted_at`/attempts columns; job_runs insert path
- `npm test`, typecheck, lint, build pass

#### Manual Verification:

- Locally with real test keys: a capture is sorted within ~2 s; a Polish title is corrected and stays Polish
- With the app closed (or offline capture then sync), the sweep sorts it within 5 min and writes job_runs
- With an invalid Jev key, tasks stay visible and unsorted; the sweep retries; the job shows failed
- Production: secrets set by the owner, function deployed, first captures sorted on the iPhone

**Implementation Note**: needs the owner's TypeSafe and Anthropic API keys (set by the owner with
`npx supabase secrets set`, never pasted in chat). Pause for manual confirmation.

---

## Phase 3: Review screens and learning

### Overview

Show what the AI did and wants to do, let the owner act in one tap, and adapt thresholds.

### Changes Required:

#### 1. Task screen and rows

**Files**: `src/app/task/[id].tsx`, `src/components/task-row.tsx`, new `src/components/ai-suggestions.tsx`

**Intent**: Fields set by AI show an "AI" badge with Undo; pending suggestions show as a strip
("Suggested: ~Work, #client, Important — Accept all / per item / Dismiss"); keywords shown and
editable; rows show a small "AI suggests" marker when suggestions are pending; "Sort with AI" button
on the task screen.

#### 2. Sort a list on request

**Files**: `src/app/lists/[id].tsx`, `src/lib/ai-api.ts`

**Intent**: "Sort with AI" on a list screen sorts its open tasks (force), in batches.

#### 3. Threshold learning

**File**: migration `<ts>_ai_threshold_learning.sql` (+ called from `ai-sort`)

**Intent**: FR-007 "learns from corrections" as threshold movement per field group.

**Contract**: `sync.adjust_ai_thresholds(owner_id)` run after each sort batch: over the last 20
decided outcomes per field group — if ≥ 3 auto-applied changes were undone or overwritten by the
owner, raise `auto_at` by 0.03 (max 0.98); if ≥ 19 of 20 suggestions were accepted unchanged, lower
`auto_at` by 0.03 (min 0.80). `suggest_at` stays 0.67. Changes to thresholds are themselves logged.

### Success Criteria:

#### Automated Verification:

- pgTAP for threshold adjustment (raise, lower, bounds)
- Unit tests for suggestion accept/dismiss UI state and badges
- `npm test`, `npm run test:db`, typecheck, lint, build pass

#### Manual Verification:

- Accepting a suggestion applies it as owner-set (AI can no longer change it); dismissing hides it
- "Sort with AI" on an existing task and on a list sorts them; nothing else changes
- Undoing several auto-applied list choices raises the list threshold (visible on the activity screen)

---

## Phase 4: Live preview while typing

### Overview

Jev's sort appears under the capture bar as the owner types.

### Changes Required:

#### 1. Edge function `ai-preview`

**File**: `supabase/functions/ai-preview/index.ts`

**Intent**: Read-only Jev call for unsaved text; owner JWT only; returns the same per-field decisions
and bands as `ai-sort`, no writes. Caches the answer briefly by text hash so `ai-sort` can reuse it.

#### 2. Capture bar chips

**Files**: `src/components/capture-bar.tsx`, new `src/components/capture-preview.tsx`, `src/hooks/use-ai-preview.ts`

**Intent**: Debounced preview (600 ms, ≥ 3 chars, abort previous, online only); chips for list, tags
and priority, mid-band ones dimmed; tapping a chip removes it (saved as an owner "none" choice);
parser-typed `~list`/`#tag`/`!` replace the matching chip. Saving never waits for the preview.

### Success Criteria:

#### Automated Verification:

- Unit tests for the debounce/abort hook and chip-to-fields mapping
- `npm test`, typecheck, lint, build pass

#### Manual Verification:

- Typing shows chips within ~1 s of pausing; fast typing sends few requests (network panel)
- Offline: no chips, capture still saves instantly
- A removed chip is not re-applied by the after-save sort

---

## Testing Strategy

### Unit Tests:

- Merge mirror: title rule (captured-only), F5 (owner time survives an AI date clear)
- Undo: restores only unchanged fields; batch undo; offline queueing
- Band logic and provider response parsing (Deno tests in `supabase/functions`)
- Preview hook: debounce, abort, offline skip, cache reuse

### Integration Tests:

- pgTAP: `apply_ai_sort` atomic apply + log; RLS on new tables; owner may change only `status`;
  threshold adjustment

### Manual Testing Steps:

1. Capture "call bob re invoce frday #client" → title corrected, tag kept (owner), list/importance applied or suggested.
2. Undo the title from the task screen → original title back.
3. Capture offline, reconnect → sorted within 5 min by the sweep.
4. Break the Jev key → task saved and visible, job shows failed, later recovers.

## Performance Considerations

Jev is ~0.1 s (vendor claim) plus ~0.3–0.5 s function overhead; Claude Haiku ~1 s. Free plan:
sweep ≈ 8.6k invocations/month, preview a few hundred a day — far below 500k. Provider costs are
cents per month.

## Migration Notes

New tables and a column default only; no destructive change. `pg_cron`/`pg_net` are enabled by
migration (available on the Free plan). Secrets are set by the owner before phase 2 deploys.

## References

- Roadmap: `context/foundation/roadmap.md` § S-04
- Review finding F5: `context/archive/2026-12-15-organise-tasks-review-fixes/reviews/impl-review.md`
- Jev docs: https://docs.typesafe.ai/ (quickstart, confidence, primitives/choice, models)
- Merge rule: `src/lib/sync-model.ts:63`, `supabase/migrations/20261216120000_review_fixes.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles.

### Phase 1: AI change log and undo

#### Automated

- [x] 1.1 Migration applies cleanly after `npm run db:reset` — 2e69240
- [x] 1.2 pgTAP: RLS, apply_ai_sort logging, title rule, F5, status-only owner edits — 2e69240
- [x] 1.3 Unit tests: merge mirror, undo, accept/dismiss — 2e69240
- [x] 1.4 Typecheck, lint and web build pass — 2e69240

#### Manual

- [x] 1.5 Activity screen lists simulated AI changes and Undo restores — 2e69240
- [x] 1.6 Undo after an owner edit reports "changed since" — 2e69240
- [x] 1.7 Same on the iPhone after deploy — 2e69240

### Phase 2: Sorting function

#### Automated

- [x] 2.1 Function unit tests (bands, parsing, retry) — ac0c0dc
- [x] 2.2 pgTAP: sweep schedule, columns, job_runs path — ac0c0dc
- [x] 2.3 npm test, typecheck, lint, build pass — ac0c0dc

#### Manual

- [x] 2.4 Local capture sorted within ~2 s; Polish title stays Polish — verified locally 2026-12-19
- [x] 2.5 Sweep sorts missed tasks within 5 min and writes job_runs — verified locally 2026-12-19
- [x] 2.6 Invalid Jev key: tasks visible, retried, job failed — verified locally 2026-12-19
- [x] 2.7 Production: secrets set, function deployed, iPhone captures sorted — verified on iPhone 2026-12-19

### Phase 3: Review screens and learning

#### Automated

- [x] 3.1 pgTAP threshold adjustment — 5137ff9
- [x] 3.2 Unit tests for suggestions and badges — 5137ff9
- [x] 3.3 npm test, test:db, typecheck, lint, build pass — 5137ff9

#### Manual

- [x] 3.4 Accept applies as owner-set; dismiss hides — verified on iPhone 2026-12-19
- [x] 3.5 Sort with AI on a task and a list — verified on iPhone 2026-12-19
- [x] 3.6 Repeated undos raise the threshold — verified on iPhone 2026-12-19

### Phase 4: Live preview while typing

#### Automated

- [x] 4.1 Unit tests for the preview hook and chip mapping — e8c6f16
- [x] 4.2 npm test, typecheck, lint, build pass — e8c6f16

#### Manual

- [x] 4.3 Chips appear within ~1 s of pausing; few requests while typing — verified on iPhone 2026-12-19
- [x] 4.4 Offline: no chips, capture saves instantly — verified on iPhone 2026-12-19
- [x] 4.5 A removed chip is not re-applied after save — verified on iPhone 2026-12-19
