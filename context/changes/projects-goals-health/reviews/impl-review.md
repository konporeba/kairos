<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Projects, Goals and Health

- **Plan**: context/changes/projects-goals-health/plan.md
- **Scope**: Phases 1–5 of 5 (full plan)
- **Date**: 2026-12-21
- **Verdict**: APPROVED
- **Findings**: 0 critical, 0 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | WARNING |
| Safety & Quality | PASS |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated checks re-run on `main` at dfa495a: `npm test` (634 passed), `npm run test:db` (615 passed), `npm run typecheck`, `npx expo lint`, `npm run build:web`. All pass. All manual checks are ticked; the last one (5.8) was confirmed by the owner in production.

Verified clean:
- The redefined `sync.apply_task_change` and `public.apply_changes` keep every earlier branch.
- RLS, column grants and the security-definer trigger functions are correct (`search_path = ''`, owner-scoped, not executable by clients).
- `last_completed_at` can't be written by a client.
- The AI is refused on goals, projects and `project_id`.
- `inActiveProject` is never stored or sent.
- Older cached builds keep working against the new schema.

## Findings

### F1 — Repeat copies of subtasks keep their own project link

- **Severity**: OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/sync-engine.ts:425
- **Detail**: The plan says `nextCopy` copies `project_id` onto the top-level copy only. The line sits in the shared `copyOf`, so a subtask that carries an old `project_id` of its own passes it to its copy. While the parent copy is live, the parent's project wins, so this has no effect. If the parent copy is later deleted, the old link counts again. The original subtask behaves the same way, so the copy only mirrors it.
- **Fix**: Copy `project_id` only when the copied task has no `parent_id` (top-level copy), as planned.
- **Decision**: FIXED — `project_id` moved from the shared copy helper to the top-level copy; the S-25 repeat test now gives the subtask an old link of its own.

### F2 — Migration comment overstates the deadlock guarantee

- **Severity**: OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270104090000_projects_goals.sql:215
- **Detail**: The comment says id-ordered locking means the refreshes "can't deadlock". That holds only between `refresh_projects` calls. The task trigger locks the task, then the project; `apply_project_change` locks the project first. Two devices syncing the same task and project at the same moment could deadlock. Postgres would abort one batch. PostgREST answers a deadlock with a 5xx, which `isDataRejection` (`sync-engine.ts:72`) does not quarantine, so the batch is re-sent. This mapping comes from PostgREST's documented error table and was not tested here. For one owner the case is very unlikely. The migration is applied, so the comment can't be changed there.
- **Fix**: Note the narrower guarantee in the next migration that touches these functions, or in `context/foundation/lessons.md`. No code change.
- **Decision**: FIXED — narrower guarantee recorded in the plan's "As built" addendum; the comment is narrowed in the next migration that redefines these functions.

### F3 — Health recompute cost grows with task count

- **Severity**: OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/projects.ts:295, src/hooks/use-project-health.ts, src/components/add-tasks.tsx:28
- **Detail**: Today's clock changes once a minute, and each change recomputes every project's health. Each `forecastGroup` call runs `workAhead` and `quadrantOf` over all later tasks, about O(open tasks × members) per minute. Separately, the Add tasks filter strips accents from every title twice on each keystroke. Both are fine at current volumes, but may become noticeable after the S-03 import.
- **Fix**: Re-check after S-03 lands. If it's slow, work out each task's quadrant once per forecast context, and memoise the Add tasks filter.
- **Decision**: FIXED — no code change; a re-check after the import was added to S-03 in the roadmap.

### F4 — Plan text differs from what was built in small ways

- **Severity**: OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Scope Discipline
- **Location**: src/lib/forecast.ts, src/lib/sync-engine.ts, src/lib/projects.ts, src/app/projects/index.tsx, src/app/goals/[id].tsx, src/app/task/[id].tsx
- **Detail**: The behaviour is right, but the plan doesn't describe these:
  - `forecastGroup(members, ctx, dueOf)` takes no deadline; `projectHealth` compares it.
  - `linkTasks` takes `{taskId, projectId}[]`, so Undo gives each task back its own earlier project.
  - Two reason texts are extra: `Deadline Fri 30 Jan`, when all open work waits on someone and the warning day hasn't come, and `Tight: could take more than 8 weeks, deadline …`.
  - The Projects and Goal screens have a capture bar; captures there land in the Inbox.
  - The task screen hides the Project picker when no projects exist.
  - The small copy (goal-completion question, "Goal not found", "No projects yet") isn't specified.
- **Fix**: Add a short "As built" addendum to the plan before archiving.
- **Decision**: FIXED — "As built" addendum added to plan.md.

## Triage summary

- Fixed: F1 (code + test), F2 (plan note), F3 (roadmap re-check), F4 (plan addendum)
