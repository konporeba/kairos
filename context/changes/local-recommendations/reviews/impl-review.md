<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Research agent (local recommendations and purchase options)

- **Plan**: context/changes/local-recommendations/plan.md
- **Scope**: All phases (1–4 of 4)
- **Date**: 2026-12-22
- **Verdict**: APPROVED
- **Findings**: 0 critical, 2 warnings, 5 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated checks re-run on 2026-12-22:
- `db:reset` ok
- `test:db` 777 passed
- `test:functions` 183 passed
- `npm test` 740 passed
- typecheck, lint and `build:web` ok

All manual rows were confirmed by the owner during implementation.

## Findings

### F1 — The research sweep records nothing when listing owners fails

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/task-research/research.ts:476
- **Detail**: `sweep()` calls `await deps.owners()` outside any try. If `auth.admin.listUsers` fails, the sweep throws, `index.ts` answers 500, and no `job_runs` row is written. That breaks the hard rule that every scheduled job writes a row, ok or failed. Job health only notices once the 30-minute grace period has passed, and the reason is lost.
- **Fix**: Catch the `owners()` failure. Fall back to the owner ids of the claimed runs and write a `failed` row for each, with the reason.
- **Decision**: FIXED: the owner-list failure is caught; the owners of the claimed runs get a failed row with the reason (test added)

### F2 — Retention keeps a picked run as a third result set; the plan doesn't record this

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: supabase/migrations/20270111090000_research.sql (`research_runs_prune`)
- **Detail**: The plan says only the current and previous result sets are kept, and that a third finished run deletes the oldest when research starts. The code prunes when a run finishes instead. It keeps the newest finished run, the newest done run before it, and any run holding the owner's pick, so a task can hold 3 runs. This is deliberate, so the pinned choice survives re-runs, and it is still bounded. The UI handles it with "Your pick … is from an older research run".
- **Fix**: Record the rule as an addendum in the plan, under What We're NOT Doing and Performance.
- **Decision**: FIXED: recorded in plan.md under "Addenda (implementation review, 2026-12-22)"

### F3 — The SQL hint filter doesn't require an empty hint

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270111100000_research_hint.sql:365-370
- **Detail**: `mayHint` in `sort.ts` writes a hint only when the task has none, but `apply_ai_sort` doesn't check this. A future caller could replace an AI-set hint. The logged `before` would then be non-null, and Undo, an owner write of a non-null hint, would be refused.
- **Fix**: Add `and v_before ->> 'research_hint' is null` to the filter, with a pgTAP check, in a new migration.
- **Decision**: FIXED: migration 20270111110000_research_hint_once.sql adds the check; pgTAP test added

### F4 — Polling never stops if a run never finishes

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/hooks/use-research.ts:50-54
- **Detail**: While the newest run is queued or running, the open task screen re-reads every 4 s. If the sweep isn't working (for example, a missing Vault secret in production), the run stays queued and polling goes on as long as the screen is open. Egress is small but unbounded.
- **Fix**: Stop polling once a run is more than about 6 minutes old (one sweep interval plus the deadline), and say that research is taking longer than usual.
- **Decision**: FIXED: polling stops 6 minutes after the run was queued (`stallsAt`/`isStalled` in research.ts), and the screen says research is taking longer than usual (tests added)

### F5 — The task text in the tidy prompt isn't fenced

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/_shared/claude.ts:37-38
- **Detail**: `Title:` and `Captured as:` are sent unfenced; the system prompt only says the text is data. A crafted title could at most set a research hint, which is logged and undoable, and research still needs the owner's tap. `research.ts` fences its input with `<task>`.
- **Fix**: Wrap the task text in the same `<task>` fence (using `fence()`), and update the expected content in `claude_test.ts`.
- **Decision**: FIXED: the tidy call fences the task text in `<task>`; `fence` moved to `_shared/claude.ts` and is shared with task-research (tests added)

### F6 — Two docs are out of date

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: context/foundation/roadmap.md:484; plan.md Performance Considerations
- **Detail**: S-28's Unknowns still list PRD Open Question 5 as open; the PRD already resolved it. The plan's Performance section still says 6 searches, but the owner chose 10.
- **Fix**: Strike Open Question 5 in the roadmap and note its resolution. Add a "Revised: 10 searches" note to the plan.
- **Decision**: FIXED: roadmap S-28 Unknowns strike Open Question 5 with its resolution; plan addenda note the revised 10 searches

### F7 — The column grant lets the owner's own session write a hint directly

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270111100000_research_hint.sql:19
- **Detail**: `grant update (research_hint, research_dismissed_at)` is needed because `sync.apply_task_change` runs with the caller's rights. It also lets a direct API update set a hint without going through the sync rules. Only the owner's own rows are affected, and the same pattern is used for `board_status`, `stuck_decided_at` and others.
- **Fix**: None needed; accept as the existing pattern.
- **Decision**: ACCEPTED: same column-grant pattern as board_status and stuck_decided_at; it only affects the owner's own rows
