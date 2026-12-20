<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Waiting-for Follow-ups (S-11)

- **Plan**: context/changes/waiting-for-follow-ups/plan.md
- **Scope**: All phases (1–5 of 5)
- **Date**: 2026-12-20
- **Verdict**: REJECTED
- **Findings**: 1 critical, 3 warnings, 5 observations

Automated checks on 2026-12-20: `npm test` (441 passed), `npm run typecheck`, `npx expo lint`, `npm run test:functions` (59 passed), `npm run test:db` (390 passed): all pass.

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | FAIL |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

## Findings

### F1 — Tasks cached before S-11 count as waiting until the full refetch

- **Severity**: ❌ CRITICAL
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/waiting.ts:16-18; src/lib/tasks.ts:480; src/lib/waiting.ts (knownPeople, waitingGroups); src/lib/sync-engine.ts:236
- **Detail**: Stored rows load as saved (`rows = stored.rows`); only rows with a queued change are normalised. A task cached before this release has `waitingFor === undefined`, and every new check uses `!== null`, so it counts as waiting. Until the columns-change refetch completes: Today and the planners show nothing, every row shows "⏳ undefined", and `knownPeople` / `waitingGroups` throw on `key(undefined)`, crashing the task editor and the Waiting screen. Online this clears in seconds; an iPhone opened offline after a deploy stays broken until it connects (breaks the offline-capture/view-today NFR and the "nothing hidden" guardrail). Earlier slices guard the same way (`task.reminders ?? []`, `task.repeatFrom ?? 'due'`). `settings.followUpTime` can likewise be `undefined` in Account. The unit test only exercises `taskEntity.normalise`, which the load path never calls.
- **Fix**: Treat a missing value as not waiting (`waitingFor != null` / `?? null`) in `isWaiting`, `todayTasks`, `knownPeople`, `waitingGroups`, and `settings.followUpTime ?? '09:00'`; add a test that feeds a row without the new fields through the engine's load path.
- **Decision**: FIXED (at the source) — `overlay()` in src/lib/sync-model.ts now runs each entity's `normalise` on stored rows, so rows saved before any release are repaired on load (tasks, settings, earlier S-08/S-10 fields). Test "rows stored before a release" in sync-engine.test.ts (fails without the fix).

### F2 — Day planner can place an undated waiting task as a filler

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/day-plan.ts:239-253
- **Detail**: The plan names `day-plan.ts` for the waiting exclusion, but it was not changed. `todayTasks` covers the main path; step 5 (fillers) filters the full `tasks` array and never checks `isWaiting`, so an undated important-not-urgent waiting task gets a best-hours slot (and the week plan counts it via today's fill ids). The day-plan test only covers a dated waiting task.
- **Fix**: Add `!isWaiting(t)` to the filler filter, with a test.
- **Decision**: FIXED — filler filter in src/lib/day-plan.ts skips waiting tasks; test "never fills best hours with a waiting task (S-11)" (fails without the fix).

### F3 — Quick-add false positives turn ordinary tasks into waiting tasks

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/capture-parser.ts:196-209
- **Detail**: Run against the parser: "Read Waiting for Godot" → waiting on Godot, title "Read"; "waiting for Monday call notes" → waiting on Monday (`DATE_WORDS` only screens the second word); "Waiting for IT ticket" → IT; "Bank owes me refund" → Bank; "Remind John owes me 50 zl" → John, title "Remind 50 zl". A waiting task leaves Today, the plans and overload and never rolls over, so a false match hides a real task until its follow-up date. The chip can be dismissed before submit, which helps only when capture is not rushed.
- **Fix**: Reject a first name word in `DATE_WORDS`; accept "waiting for/on" only at line start or after punctuation; anchor "<Name> owes me" to the start of the line; add tests for the cases above.
  - Strength: Keeps the documented phrases ("Report waiting for Anna" still needs a look — decide whether mid-line "waiting for" stays allowed) while closing the observed misfires.
  - Tradeoff: Mid-sentence phrasing like "Report waiting for Anna" may stop matching if anchoring is strict; the planned test case must be kept or consciously changed.
  - Confidence: MED — the cases were reproduced; the right anchoring rule is a product call.
  - Blind spot: How the owner actually phrases captures; no corpus of real inputs checked.
- **Decision**: FIXED — names need a lowercase second letter (no acronyms); a day, month, today or tomorrow is never a name; a capital "Waiting" only at line start or after punctuation; "<Name> owes me" only at line start. Test "does not read a day, an acronym, a mid-line title or a mid-line \"owes me\" as a person" (fails without the fix). "Bank owes me" at line start still matches (accepted).

### F4 — "Back to me" on an overdue waiting task logs the waiting period as a postponement

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/waiting.ts:104; supabase/migrations/20261228090000_waiting_for.sql:423, :461
- **Detail**: Roll-over skips waiting tasks, so an overdue waiting task keeps its old due date. "Back to me" writes only `{waiting_for: null}`; the next nightly roll-over then moves it and records an automatic postponement from the old date, so the whole waiting period counts as the owner's slip (FR-028 days slipped, chronic marker). The plan says a waiting task's dates never count.
- **Fix**: "Back to me" also moves a past `due_date` to today in the same owner change (device `followUpFields`), with a unit test and a pgTAP case "back to me, then roll-over adds no postponement".
  - Strength: One owner change, no new server rule; the owner's own action sets the new date, so no AI overwrite.
  - Tradeoff: Changes the task's due date as a side effect of "Back to me"; must be visible in Undo (restore the old date too).
  - Confidence: MED — straightforward, but Undo must restore `due_date` as well.
  - Blind spot: Other paths that clear `waiting_for` (the editor's "Not waiting" chip, future S-12/S-18 writers) would still need the same handling; a server-side rule would cover all of them.
- **Decision**: FIXED via Fix A + trigger — `followUpFields` "back" moves a past due date to today (Undo in follow-ups.tsx restores it); new migration `20261228120000_waiting_back_to_me.sql` makes `record_owner_postponement` also skip when the task was waiting before the change (Fix A alone would have logged an owner postponement). Tests: waiting.test.ts, `supabase/tests/waiting_back_to_me.test.sql` (fails without the migration). Needs `db push` to production. Remaining gap: the editor's "Not waiting" chip on an overdue task does not move the date.

### F5 — Sender falls back to UTC, SQL to Europe/Warsaw

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/send-reminders/send.ts:125-131, :171; index.ts:76-81
- **Detail**: If `owner_settings` can't be read, the sender uses UTC; with a follow-up time before ~01:00 local, `dayIn(fire_at)` gives the previous day and the claim is skipped as "follow-up moved" — the push is silently lost.
- **Fix**: Fall back to the same default zone as `sync.owner_time_zone`, or retry when the zone is unknown.
- **Decision**: FIXED — `dayIn` falls back to Europe/Warsaw when the zone is unknown or invalid; send_test.ts updated. Needs `functions deploy send-reminders` to production.

### F6 — Two follow-up pushes on one day if the follow-up time is moved later

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20261228100000_follow_up_push.sql:82-94; send.ts:134-140
- **Detail**: The key is `(task_id, kind, fire_at)` and the stale check compares only the day, so changing `follow_up_time` later on a day already nudged makes and sends a second claim.
- **Fix**: Add `not exists` for a sent `follow_up` claim on the same task and local day to the claim insert (or accept and note it).
- **Decision**: FIXED — new migration `20261228130000_follow_up_once_a_day.sql` redefines `jobs.reminders_due` with a "not already claimed that local day" check; test `supabase/tests/follow_up_once_a_day.test.sql` (fails without the migration). Needs `db push` to production.

### F7 — Plan not updated for UI and structure drift

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/app/waiting.tsx; src/components/follow-ups.tsx; src/components/waiting-field.tsx; src/components/follow-up-time.tsx
- **Detail**: Equivalent implementations that differ from the plan: the Waiting list is its own route `/waiting` (not a `'waiting'` branch at `/lists/waiting`); no `followUp(taskId, action)` engine helper (the component calls `update` with `followUpFields`, still one owner change); no "Pick date" action on Today (tap opens the editor); the editor shows a name input with a "Not waiting" chip instead of an unset-state toggle; new `follow-up-time.tsx`; `use-tasks.ts` unchanged (generic `setHours`). Planner tests check "back in after Back to me" only for the day plan.
- **Fix**: Add a short "Deviations" note to the plan's Phase 2 recording these.
- **Decision**: FIXED — "Deviations" subsection added after Phase 2 in plan.md.

### F8 — Name input has no length limit

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/waiting-field.tsx:54-60
- **Detail**: No `maxLength`; device and server silently cut names to 80 characters.
- **Fix**: Add `maxLength={80}`.
- **Decision**: FIXED — `maxLength={80}` on the name input.

### F9 — iPhone checks ticked before the follow-up sender was in production

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: plan.md Progress 5.3, 5.4
- **Detail**: 5.3 (follow-up push on the iPhone) and 5.4 (actions from Today on the iPhone) were ticked while production lacked the migrations and the follow-up sender (both deployed 2026-12-20 after the ticks). Phase 5 step 4 (reminders heartbeat stays ok) has no recorded evidence.
- **Fix**: Re-run 5.3 and 5.4 on the iPhone (after F1 is fixed) and check the `reminders` heartbeat in production.
- **Decision**: FIXED — 5.3 and 5.4 unticked in plan.md until re-run on the iPhone after the review fixes are deployed.
