<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Task Search

- **Plan**: context/changes/task-search/plan.md
- **Scope**: All 3 phases
- **Date**: 2026-12-22
- **Verdict**: APPROVED
- **Findings**: 0 critical, 1 warning, 3 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated checks re-run at review time: `npm test` (761 passed), `npm run typecheck`, `npx expo lint`, `npm run test:db` (PASS), `npm run build:web`, all passing. Every changed file is named in the plan. The owner confirmed manual checks 2.6 and 3.6–3.12.

## Findings

### F1 — Tag lookup re-sorts every tag for every task on each keystroke

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/search.ts:84
- **Detail**: `matchWith` calls `tagsOf(task, tags)`, which filters and sorts all live tags (`liveTags`) once per task. `searchTasks` already builds `names.tag` (live tag id → words) once per search, so the sort is wasted work: O(tasks × tags log tags) per keystroke. That is noticeable after the S-03 import, and against the plan's Performance Considerations.
- **Fix**: Read the task's tag words from `task.tagIds.flatMap((id) => names.tag.get(id) ?? [])`. The map already holds only live tags, so `tagsOf` and the `tags` parameter of `matchWith` go away.
- **Decision**: FIXED

### F2 — Cap message says "most recent", but title hits come first

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/search-results.tsx:96
- **Detail**: The server orders title hits first, then most recently completed. When 50 rows come back, they aren't the 50 most recent, so "Showing the 50 most recent" is inaccurate. The wording came from the plan.
- **Fix**: Change the copy to "Showing the first 50 — add a word to narrow it."
- **Decision**: FIXED

### F3 — Older-search query rule has no unit test

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Success Criteria
- **Location**: src/hooks/use-older-search.ts:21
- **Detail**: `olderQueryOf` is pure and decides when the server is asked (≥ 2 characters, plain words). It is untested; only the browser check covered it. The plan required no hook test, but this rule mirrors the server's one-letter cut-off and could drift from it unnoticed.
- **Fix**: Add a short test: "r" → null, "  " → null, "Żółty  klucz" → "zolty klucz", "a b" → "a b".
- **Decision**: FIXED (test in src/lib/__tests__/older-search.test.ts)

### F4 — Letters outside Polish fold differently on device and server

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/search.ts:11, supabase/migrations/20270112090000_task_search.sql:16
- **Detail**: The server's `unaccent` folds ß → ss, ø → o and æ → ae; the device's NFD stripping leaves them alone. Each side is consistent with itself, but "soren" would find "Søren" only among older completed tasks. Polish (ą ć ę ł ń ó ś ź ż) folds the same on both sides, as tested.
- **Fix**: Note the known difference in the comment at the top of search.ts. Mapping these letters on the device is not worth it for the owner's data.
- **Decision**: FIXED
