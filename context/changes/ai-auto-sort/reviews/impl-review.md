<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: AI Auto-Sort with Confidence (S-04)

- **Plan**: context/changes/ai-auto-sort/plan.md
- **Scope**: Phases 1–4 of 4 (full plan; commits 2e69240, ac0c0dc, 5137ff9, e8c6f16)
- **Date**: 2026-12-19
- **Verdict**: REJECTED
- **Findings**: 1 critical, 5 warnings, 4 observations

Automated checks at HEAD all pass: lint, typecheck, `npm test` (234), `npm run test:functions` (33), `npm run test:db` (205), `npm run build:web`. Manual checks: all ticked, verified locally and on the iPhone on 2026-12-19.

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | WARNING |
| Safety & Quality | FAIL |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | PASS |

## Findings

### F1 — AI-written `urgent = false` permanently cancels deadline urgency

- **Severity**: ❌ CRITICAL
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/ai-sort/sort.ts:108-117, src/lib/priority.ts:50
- **Detail**:
  - For an unmarked task (`urgent: null`), `decide()` applies any confident Jev answer that differs from the current value, so a confident "Not urgent" is applied as `urgent = false`.
  - `quadrantOf` treats `false` as an explicit mark and checks it before the overdue and due-soon rules. The task therefore never becomes urgent, even when it is overdue.
  - The planner then places it as Q2 or Q4, and Q4 is suggested for deletion.
  - This contradicts the PRD rule that a task is urgent when its deadline is soon.
  - Seen in the local smoke test: the Polish test task got `urgent=false` from the AI.
  - Production has no rows affected yet (0 AI-set `urgent=false`). It has 1 AI-set `important=false`, which is harmless because `quadrantOf` treats false and null alike for importance.
  - The live preview already shows only "yes" chips.
- **Fix**: In `decide()`, write `important`/`urgent` only when the value is `true` (null already means "not marked / by due date"). Add a Deno test, and a fix-forward migration that resets AI-sourced `false` marks to null.
- **Decision**: FIXED

### F2 — Stale suggestions can overwrite later owner edits when accepted

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261217090000_ai_change_log.sql:395-419, src/lib/ai-changes.ts:156-161, src/lib/sync-engine.ts (acceptSuggestion)
- **Detail**:
  - A suggestion is superseded only when a newer suggestion for the same field arrives. An owner edit, or an applied AI decision, leaves it active.
  - A `tag_ids` suggestion stores the whole tag set as it was at sort time. If the owner changes tags afterwards, Accept or "Accept all" writes back that old set and drops the owner's newer tags.
  - A list suggestion accepted after the owner has moved the task also moves it back.
- **Fix**: Treat a suggestion as stale when the task's current value no longer equals its `before`: hide it and auto-dismiss it, mirroring `canUndo`. Accept tag suggestions as a delta (add the suggested ids to the current set).
  - Strength: The same rule already guards Undo, so one check covers both lists and tags.
  - Tradeoff: Suggestions disappear after unrelated tag edits; the owner can tap "Sort with AI" again.
  - Confidence: HIGH — `sameValue`/`taskValue` already exist.
  - Blind spot: An offline device may show a suggestion as fresh until it syncs.
- **Decision**: FIXED

### F3 — An owner edit that syncs after the AI's write is silently dropped

- **Severity**: ⚠️ WARNING
- **Impact**: 🔬 HIGH — architectural stakes; think carefully before deciding
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261217090000_ai_change_log.sql:233 and :384; device mirror in src/lib/sync-model.ts
- **Detail**:
  - The AI stamps its write with `greatest(now(), max stamp + 1 ms)`.
  - An owner change made earlier, offline or on another device, that reaches the server later fails the "later edit wins" test (`v_edited_at > stamp`) and is dropped. The AI's value stays on every device.
  - The change is logged and can be undone, but in effect the AI has overwritten an owner choice, which breaks a PRD hard rule.
  - Device clock skew makes the window wider.
- **Fix A ⭐ Recommended**: An `owner` change to a field whose current source is `ai` wins regardless of stamp order, in SQL and in the device `mayApply` hook, with a pgTAP case.
  - Strength: Makes "owner beats AI" absolute, as the PRD states.
  - Tradeoff: Touches the core merge rule on both sides; needs careful tests.
  - Confidence: HIGH — the merge already branches on source.
  - Blind spot: Two owner devices editing the same AI-set field: the last to arrive wins rather than the latest edit.
- **Fix B**: Compare an owner change only against the previous owner stamp of that field.
  - Strength: Keeps last-writer-wins between the owner's own devices.
  - Tradeoff: Needs a per-field "last owner stamp", which is a schema change.
  - Confidence: MED — more moving parts.
  - Blind spot: Not yet designed.
- **Decision**: FIXED (Fix A, plus a re-sent capture never undoes the AI title fix)

### F4 — The 2-minute claim is shorter than the worst-case run

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261217120000_ai_sort.sql:50, supabase/functions/ai-sort/index.ts:16,125, sort.ts:198-231
- **Detail**:
  - A device call claims up to 50 tasks and works through them 4 at a time.
  - When a provider is slow (8 s timeout plus one Claude retry), a run can take about 200 s. That is more than the 120 s claim and the 150 s wall-clock limit.
  - Effects: a sweep can re-claim tasks the first run hasn't finished, which doubles the cost; tasks the killed run never reached keep a used attempt.
- **Fix**: Claim only `concurrency` tasks per round. Set a run deadline of about 100 s, after which no new task starts. Make the claim TTL longer than the wall clock (3 min).
- **Decision**: FIXED (run deadline + release + 3-minute claim, instead of claiming per round)

### F5 — Tasks that run out of attempts are never sorted and never surfaced

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261217120000_ai_sort.sql:49, supabase/functions/ai-sort/sort.ts:235-238
- **Detail**:
  - A provider outage or bad key lasting about 20 minutes (5 claims) uses up every attempt for the tasks captured during it.
  - After that, the sweep reports `ok "Sorted 0 of 0"`, so the job warning clears while those tasks stay unsorted for good.
  - The tasks stay visible (the guardrail holds), but FR-007 is silently not done for them.
- **Fix**: Let attempts cool down: retry exhausted tasks once a day, for example by resetting attempts when the last claim is more than 24 h old. Make the sweep's detail say "N tasks waiting after failed attempts" and report `failed` while any exist.
  - Strength: Recovers by itself after outages and stays visible in job health.
  - Tradeoff: One more condition in `claim_ai_sort` and one count query per sweep.
  - Confidence: HIGH.
  - Blind spot: How the app shows a failed sweep with an "ok"-ish cause; check the job-health wording.
- **Decision**: FIXED

### F6 — Planned preview→sort Jev cache is missing

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/functions/ai-preview/preview.ts, supabase/functions/ai-sort/sort.ts:185
- **Detail**: The plan says the preview "caches the answer briefly by text hash so ai-sort can reuse it", so that a capture costs one Jev call. There is no cache, so a capture costs two. This isn't documented anywhere. The cost is negligible: input-only billing and far below the Free plan's invocation limit.
- **Fix**: Record in the plan that the cache was dropped (edge functions have no shared memory, so it would need a table), and keep two calls.
- **Decision**: FIXED (documented as dropped in change.md)

### F7 — Undocumented drifts and wider-than-planned grants

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence / Pattern Consistency
- **Location**: 20261217090000_ai_change_log.sql:90 and :241-251, 20261217120000_ai_sort.sql:13-20, 20261218090000_ai_threshold_learning.sql, ai-sort/index.ts:76,124
- **Detail**: Four places where the code differs from the plan or from the project's own lockdown pattern:
  1. F5 rule: when an AI date-clear meets an owner-set time, the clear is refused, rather than the date being cleared while the time is kept. This is safer, but it isn't in the plan.
  2. Threshold learning runs before each sort batch, not after.
  3. The owner can directly update `ai_changes.field_edited_at` and `field_source`, beyond `status`.
  4. The "server only" task columns `ai_sorted_at`, `ai_sort_started_at` and `ai_sort_attempts` keep the default owner UPDATE grant.
- **Fix**: Add a "Deviations" note to change.md for items 1–2. Add a migration that revokes direct UPDATE on those `ai_changes` stamp columns and the three task columns from `authenticated`.
- **Decision**: FIXED (deviations documented; task sort columns locked; ai_changes stamp grants kept — needed by the owner-run sync function)

### F8 — Two silent outcomes: a sweep crash writes no run, and "Sort with AI" can do nothing

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/ai-sort/index.ts:69-90, src/app/task/[id].tsx:301-305
- **Detail**:
  - A claim or database error in the sweep returns 500 without a `job_runs` row, so the warning shows only after 35 minutes, as "overdue" with no reason.
  - "Sort with AI" tapped while another run holds the claim returns `sorted: 0` and looks like success.
- **Fix**: Wrap each owner's sweep in try/catch and insert a `failed` run with the message. Return `claimed` to the client and show "Already being sorted — try again in a moment".
- **Decision**: FIXED

### F9 — Learning counts any later owner edit as an AI mistake

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261218090000_ai_threshold_learning.sql:72-84
- **Detail**: Moving a task to another list weeks later, or accepting a tag suggestion on top of applied tags, counts as a correction and raises `auto_at`, although the AI wasn't wrong.
- **Fix**: Count a correction only if the owner changed the value away from the AI's `after` within 7 days of the AI change.
- **Decision**: FIXED

### F10 — Unbounded tag questions; `today()` hard-codes Europe/Warsaw

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: supabase/functions/_shared/jev.ts:75-81, supabase/functions/_shared/http.ts:54-56
- **Detail**:
  - There is one Jev question per tag with no cap, so request size grows with the tag set after the S-03 import, on every sort and every preview.
  - `today()` ignores `owner_settings.time_zone`.
- **Fix**: Cap the tags sent to Jev at 50, most used first. Pass the owner's time zone into `today()`.
- **Decision**: FIXED
