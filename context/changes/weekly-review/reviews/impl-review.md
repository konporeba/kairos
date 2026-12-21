<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Weekly Review (S-27)

- **Plan**: context/changes/weekly-review/plan.md
- **Scope**: All phases (1–5 of 5)
- **Date**: 2026-12-21
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 3 warnings, 7 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | WARNING |
| Success Criteria | WARNING |

Automated checks re-run on 2026-12-21, all passing: `npm test` (690), typecheck, lint, `test:functions` (155), `test:db` (45 files, 694), `build:web`. Nothing listed in "What We're NOT Doing" was built. The 4 deviations agreed during implementation are present: the wins migration, `opened_at` for the current week only, a moved slipped task hidden for the visit, and the extracted `FollowUpRow`.

## Findings

### F1 — weekly_reviews keeps full table grants, so a direct API write skips the sync rules

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Pattern Consistency / Safety & Quality
- **Location**: supabase/migrations/20270109090000_weekly_review.sql:169-176
- **Detail**: The table has RLS policies but no `revoke all … from anon, authenticated` followed by column grants. Sibling tables have them (goals: 20270104090000_projects_goals.sql:39-42; ready_by_shares; time_entries).
  - Any owner JWT can PATCH `/rest/v1/weekly_reviews` directly. That includes the owner's AI tools, which act with owner access under FR-008.
  - Such a PATCH can set `summary_text`, `figures`, `summary_status` and `summary_attempts`, or move `opened_at` and `finished_at`. That gets around "the AI never writes a review" and first-write-wins in `sync.apply_weekly_review_change`.
  - The original migration is already in production.
- **Fix**: A fix-forward migration:
  - `revoke all on public.weekly_reviews from anon, authenticated`
  - `grant select` to authenticated
  - `grant insert (id, week_start, opened_at, finished_at, field_edited_at, field_source)`
  - `grant update (opened_at, finished_at, field_edited_at, field_source)`
  - A pgTAP case that a direct update of `summary_text` is refused.
  - Strength: Matches the column-grant pattern used for every other synced table. `apply_changes` is `security invoker`, so it needs only these columns.
  - Tradeoff: One more production migration (`db push`).
  - Confidence: HIGH. The sibling pattern is identical.
  - Blind spot: The trigger on `updated_at` must not need its own column grant. Check with the existing sync tests.
- **Decision**: FIXED — migration 20270109130000_weekly_review_grants.sql + 3 pgTAP cases (local; production push pending)

### F2 — Failures to write the summary text can go unnoticed

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality (reliability / job health)
- **Location**: supabase/migrations/20270109110000_weekly_summary_job.sql:113-137; supabase/functions/weekly-summary/index.ts:62-69; write.ts:143-146; src/lib/job-health.ts:71
- **Detail**: The job writes its hourly `ok` heartbeat whatever the function did.
  - The function's failed run, written after 3 attempts, is replaced by the next `ok` within an hour, because `jobHealth` reads only the newest run. The warning on Account and Today then disappears.
  - A 401 (Vault and function secrets out of step), or a crash in the function before an attempt, writes no `job_runs` row at all. The row stays `pending`, the screen shows "Writing summary…" with no Retry, and the job keeps posting every 5 minutes (about 8.6k wasted invocations a month, still within Free).
  - The meeting-notes function writes its own `job_runs` row for every sweep, including crashes.
- **Fix**: Make the job's hourly run `failed` while any row for this or last week has been `pending` for more than about 1 hour, or is `failed`. Show Retry for a row pending more than 1 hour.
  - Strength: One place, the job, owns health. It covers crashes, auth failures and the 3-attempt cap.
  - Tradeoff: The job reads `weekly_reviews` each hour. That is one indexed query.
  - Confidence: MED. Needs pgTAP cases for pending > 1 h and failed.
  - Blind spot: The warning wording on Account for this case.
- **Decision**: FIXED — migration 20270109140000_weekly_summary_health.sql (hourly run failed while text is failed or pending > 1 h) + 3 pgTAP cases; Retry shown for a row pending > 1 h (weekly-review-summary.tsx). Production push pending.

### F3 — Retry's attempt claim can let two writers run, and a late failure can wipe good text

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality (race)
- **Location**: supabase/functions/weekly-summary/write.ts:129-131, 178; index.ts:31-39
- **Detail**: `retry` calls `summarise(deps, row, 0)`, which claims from `row.summary_attempts` to `1`.
  - When the row is at 1, the claim `1 → 1` excludes nobody. A sweep or a second device's Retry runs as well.
  - `save` is unguarded. If one writer saves `ok` and the other then fails, it saves `summary_text: null, status: 'pending'` over the good text.
- **Fix**: Have the claim always change a value (e.g. a `summary_claim uuid`, or always `attempts + 1` with the cap applied to sweeps only), guard `save` with the same token, and add write_test cases.
- **Decision**: FIXED — every claim moves summary_attempts n→n+1 (Retry too, uncapped); save never overwrites ok text and a failure saves only while its attempt is the latest claim (write.ts, index.ts); 2 new write_test cases. Behaviour change: a failed Retry from 'failed' stays 'failed' (Retry shown again) instead of starting a fresh job round.

### F4 — weekly-summary writes filter on id only

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/functions/weekly-summary/index.ts:32, 37
- **Detail**: The plan says that with the service key, every write filters on `owner_id`. `claimAttempt` and `save` filter on `id` only. The ids come from rows read with the owner filter, so the risk is low.
- **Fix**: Add `.eq('owner_id', owner)` to both. This can be done together with F3.
- **Decision**: FIXED — with F3: claimAttempt and save filter on owner_id (index.ts), with a test.

### F5 — A device insert and the job's insert of the same week can collide

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality (race)
- **Location**: 20270109090000_weekly_review.sql:203-221 vs 20270109110000_weekly_summary_job.sql:78-85
- **Detail**: If the job inserts the row between the device's `select … for update` and its `insert`, the device's batch fails once with a unique violation. It retries and succeeds, so nothing is lost.
- **Fix**: `insert … on conflict (id) do nothing`, then select the row again `for update`.
- **Decision**: FIXED — migration 20270109150000_weekly_review_insert_race.sql (insert … on conflict do nothing, then select for update). The race itself can't be staged in one pgTAP transaction; the existing create/first-write-wins cases still pass. Production push pending.

### F6 — Finishing is shown before it is saved, and a failure is unhandled

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/weekly-review.tsx:86, 92-96
- **Detail**: `void saveWeeklyReview(...)` has no rejection handler. If the device can't store the change, the rejection is unhandled while "✓ Review done" already shows.
- **Fix**: Catch the rejection, show "Couldn't save on this device. Try again.", and reset `finishedHere` (as `copy-ready-by.tsx` does).
- **Decision**: FIXED — finish() catches the save failure, resets the local ✓ and shows "Couldn't save on this device. Try again."; the opened_at write is caught and retried (weekly-review.tsx).

### F7 — The week plan is built twice on every minute tick

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality (performance)
- **Location**: src/app/weekly-review.tsx:97-98
- **Detail**: The screen calls `useWeekPlan(now)` only for `approvalNeeded`, on every step, while `WeekPlanView` builds the same plan again.
- **Fix**: Render step 4's body in a child component, so the screen's plan is built only on that step.
- **Decision**: FIXED — step 4 moved into NextWeekStep (weekly-review.tsx); the screen's week plan is built only while step 4 is shown.

### F8 — orderWins and quadrantAtCompletion are exported and tested but never used

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/weekly-review.ts:103, 121
- **Detail**: The plan meant `orderWins` to merge the offline snapshot with tasks still on the device. Offline, the screen shows only the snapshot's top 5, which is acceptable, so this code is dead.
- **Fix**: Remove both functions and their tests, or note them as kept for a later offline merge.
- **Decision**: FIXED — orderWins, quadrantAtCompletion and their unit tests removed; the wins order and quadrant rule stay pinned by pgTAP.

### F9 — Day boundaries for late follow-ups differ between the server and the device

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: 20270109100000_weekly_review_figures.sql:183-187; src/components/weekly-review-slipped.tsx:33
- **Detail**: The SQL counts `late_follow_ups` as of the owner's today, not as of the moment's day as the plan words it, so a catch-up or past-week read uses today. The device lists late follow-ups by the device's day (`localDay`), not `settings.timeZone`, as Today's `FollowUps` does.
- **Fix**: Accept it as is: the counts differ only at midnight edges, and the device stays consistent with Today.
- **Decision**: ACCEPTED — the counts differ only around midnight; the device stays consistent with Today's follow-ups.

### F10 — Manual checks 5.3, 5.5 and 5.6 are ticked without production evidence; small test gaps

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: context/changes/weekly-review/plan.md:566-569
- **Detail**: At 21:41 UTC, production showed 0 `weekly_summary` pushes, the only review not finished, 0 `weekly-summary` job runs, and the review time never edited. The owner asked for the rows to be ticked anyway. 5.7 is still open.
  - Test gaps: `wrap_up_push.test.sql` was not updated (nothing breaks).
  - Test gaps: "setting moved to an earlier day" has no case of its own; the 3-hours-late case stands in.
  - Test gaps: the DST case is tested on `summaryMoment`, not on `reviewWeek`.
- **Fix**: Re-check production after the next real push (or on 28 Dec, with 5.7), and add the two missing pgTAP cases when F1–F3 are fixed.
- **Decision**: FIXED (tests) — pgTAP: review day moved earlier this week → summarised at once, push only if the moment is under 2 h old; unit: reviewWeek turns at 18:00 local on both DST weekends. Production re-check of push, approval and job runs stays open with 5.7 (28 Dec).

## Triage (2026-12-21)

- **Fixed:** F1, F2, F3, F4 (with F3), F5, F6, F7, F8, F10 (tests).
- **Accepted:** F9.
- **Still to do:**
  - Push migrations 20270109130000–20270109150000 to production.
  - Deploy `weekly-summary` again (F3, F4).
  - Merge to `main` for the device fixes (F2 Retry, F6, F7, F8).
  - Re-check production with 5.7 on 28 Dec.
- **Checks after the fixes:** `npm test` 688, typecheck, lint, `test:functions` 157, `test:db` (`weekly_review` 40), `build:web`.
