<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Habits (S-24)

- **Plan**: context/changes/habits/plan.md
- **Scope**: Phases 1–5 of 5 (full plan; diff ba565e5..ad72ec7)
- **Date**: 2026-12-23
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 4 warnings, 4 observations

Everything is already on production, so a fix needs a new migration and a redeploy; nothing gets rolled back.

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

Automated checks rerun on main (504112b): lint, typecheck, `npm test` (899), `npm run test:functions` (281), `npm run test:db` (63 files, 1082 tests) and `npm run build:web` all pass.

## Findings

### F1 — Device and server can disagree on "today" for check-ins

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Plan Adherence
- **Location**: src/lib/sync-engine.ts:1227; supabase/migrations/20270119090000_habits.sql:419-420
- **Detail**: The plan says both sides judge the back-fill window in the owner's time zone. The device picks "today" from its own clock (`localDay(now())`). The server picks it from `owner_settings.time_zone` (`sync.caller_time_zone()`) and refuses a day after its today or more than 7 days back, with error 22023. On a device in a different time zone from the owner's setting (travel, or before the zone is set), a check-in near midnight can be refused, and it then sits in "couldn't sync". Nothing tests this case.
- **Fix A ⭐ Recommended**: Have the server accept one extra day each way (edit day −8 to edit day +1). The device keeps its strict 7-day check.
  - Strength: A one-line change in a new migration; the device and every other part of the app keep using the device's day.
  - Tradeoff: The server rule is a day looser than the screen's.
  - Confidence: HIGH — the refusal comes only from that comparison.
  - Blind spot: Time zones more than 24 hours apart can't happen, so one day of slack covers every case.
- **Fix B**: Have the device judge habit days in the owner's saved time zone.
  - Strength: Both sides use exactly the same day.
  - Tradeoff: Habits would then use a different "today" from the rest of the app, which goes by the device's clock. Today, the strip and the push could still disagree.
  - Confidence: MED — touches the habit rules and the engine actions.
  - Blind spot: The owner may not have set a time zone yet.
- **Decision**: FIXED (Fix A) — 20270120090000_habit_review_fixes.sql: window −8 … +1

### F2 — Changing a habit's target re-judges its past

- **Severity**: ⚠️ WARNING
- **Impact**: 🔬 HIGH — architectural stakes; think carefully before deciding
- **Dimension**: Plan Adherence
- **Location**: src/lib/habits.ts:407; supabase/migrations/20270119100000_habit_push.sql:69
- **Detail**: `target` is a plain field on the habit, not part of the dated schedule history. Both the device's streak (`doneOn`) and the server's `week_done` count a day as done against the current target. Raising a target from 1 to 8 turns every past one-tap day into a miss, so the streak falls. That contradicts the plan's rule that schedule edits apply from today and history is never re-judged. The plan itself left this gap.
- **Fix A ⭐ Recommended**: Move `target` into each dated schedule entry, so a target edit starts a new entry from today, the same way a schedule edit does.
  - Strength: Honours your decision that edits apply from today; it reuses the existing dated-history mechanism.
  - Tradeoff: A migration that moves existing targets into the entries, plus changes to server and device normalisation, the form and the tests. About a phase of work.
  - Confidence: MED — the schedule history already carries a `resume` shape the same way.
  - Blind spot: Existing production habits need their target copied into every entry.
- **Fix B**: Keep the current behaviour and add it to "What We're NOT Doing"; the form warns that a new target applies to past days too.
  - Strength: Small: a line in the plan and some copy in the form.
  - Tradeoff: The streak can still drop when you raise a target.
  - Confidence: HIGH.
  - Blind spot: None significant.
- **Decision**: FIXED (Fix A) — target per schedule entry; targetOn / retargetSchedule / sync.habit_target_on; existing entries backfilled

### F3 — Server and device treat an un-marked day off differently

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/migrations/20270119100000_habit_push.sql:63-64, 70-73; src/lib/habits.ts:277-286
- **Detail**: On the device, a day plan overrides a closed day's outcome: un-marking a day off counts. The server's `habit_standing` counts a day off if either `day_plans` or `plan_days` says so. For a day closed as "off" and later un-marked, the server skips the reminder, or lowers a weekly habit's quota, while Today shows the habit as due. The migration's header says it mirrors the device.
- **Fix**: In a new migration, have `habit_standing` use the day plan's `day_off` when a day plan exists and fall back to `plan_days` only when it doesn't, plus a pgTAP case for "un-marked after close".
- **Decision**: FIXED — sync.habit_day_off: the day plan wins when there is one

### F4 — One malformed schedule can stall the per-minute reminders job

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270119100000_habit_push.sql:55-56, 74; supabase/migrations/20270119090000_habits.sql:204, 234-237
- **Detail**: `habit_standing` casts `from` to a date and `per_week` to an integer without a guard. The table only requires `schedules` to be a non-empty array, and `authenticated` may write `schedules` directly through PostgREST, which skips `sync.habit_schedules`. One bad entry on a habit with a reminder makes `jobs.reminders_due` raise. That rolls back every claim that minute (task reminders, follow-ups, wrap-up) and its heartbeat, for as long as the habit is in its 15-minute window. The app always writes through `apply_changes`, so this needs a direct write.
- **Fix**: Add a check constraint `schedules = sync.habit_schedules(schedules)` on `public.habits`, so only normalised schedules can be stored.
- **Decision**: FIXED — check habits_schedules_normalised (null refused too)

### F5 — Two screen behaviours differ from the plan without being written down

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/app/habits/[id].tsx:44-49; src/app/(tabs)/index.tsx:174
- **Detail**: Delete happens at once with an Undo toast; the plan said "Delete with a confirm". The Today strip sits after Due now and Follow-ups and before the wrap-up and promise cards; the plan said just before the task list. Both are reasonable and match how the app handles similar cases.
- **Fix**: Record both as departures in the plan.
- **Decision**: FIXED — recorded as departures in the plan addendum

### F6 — `habit_standing` counts check-ins without checking their owner

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270119100000_habit_push.sql:61, 69; supabase/migrations/20270119090000_habits.sql:274
- **Detail**: The direct insert grant on `habit_checkins` lets an account add a check-in under someone else's `habit_id`; foreign-key checks ignore RLS. That row would take the `(habit_id, day)` slot, and `habit_standing` would count it. Other synced tables (`time_entries`, `task_attachments`) work the same way, and nobody else can sign up, so this can't happen in practice.
- **Fix**: Add `and c.owner_id = v_habit.owner_id` to both check-in queries in `habit_standing`, in the same migration as F3.
- **Decision**: FIXED — owner filter on both check-in queries in sync.habit_standing

### F7 — Schedule history is trimmed to the newest 100 entries

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270119090000_habits.sql:136; src/lib/habits.ts (normaliseSchedules)
- **Detail**: Past 100 edits, the oldest entries are dropped. The habit's start date then moves forward: older days are judged under the oldest remaining schedule, and older check-ins are refused. It needs over 100 edits or archive cycles on one habit.
- **Fix**: Note the limit in the plan's "What We're NOT Doing".
- **Decision**: FIXED — limit noted in the plan under What We're NOT Doing

### F8 — The habit push test fails in the 5 minutes after midnight in Warsaw

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: supabase/tests/habit_push.test.sql:59
- **Detail**: The test sets the reminder 5 minutes before now in Warsaw. Just after midnight that is yesterday's date, while the job claims for today, so the claim assertions fail. The sibling wrap-up test has the same pattern.
- **Fix**: Give the test owner a time zone chosen so that the local time is not just past midnight.
- **Decision**: FIXED — habit_push.test.sql picks a time zone away from midnight
