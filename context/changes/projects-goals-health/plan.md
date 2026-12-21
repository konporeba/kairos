# Projects, Goals and Health Implementation Plan

## Overview

Roadmap S-25 (PRD FR-017). A task can belong to a project, and a project to a goal. Each project shows whether it is on track, at risk or stalled, with the reason. Tasks in an active project count as important unless you mark them otherwise, as the PRD's business logic says.

Projects and goals sync like lists. Health is computed on the device from the forecast. The server only keeps each project's last completion.

## Current State Analysis

- **No projects or goals exist.** Lists and folders are the pattern to follow: ids made on the device, per-field merge, soft delete, no foreign keys between synced rows ([20261215200000_folders_lists.sql](../../../supabase/migrations/20261215200000_folders_lists.sql), [lists.ts](../../../src/lib/lists.ts)).
- **The device can't see 14 days back.** It keeps completed tasks for 7 days, and for a year only when time was logged on them ([tasks.ts](../../../src/lib/tasks.ts), `taskEntity.keep`). The stalled rule needs the server's help.
- **The forecast answers for one task.** `forecastFor` counts work ahead of a task, and leaves out undated tasks in the same quadrant ([forecast.ts](../../../src/lib/forecast.ts), `workAhead`). Ten undated project tasks would each look fine and still not fit together.
- **Importance comes only from marks.** `quadrantOf` treats an unmarked task as not important ([priority.ts](../../../src/lib/priority.ts)). The day plan, week plan, overload warning, matrix, streak and forecast all call it.
- **The latest server functions** are `sync.apply_task_change` in [20261229100000_meeting_notes.sql](../../../supabase/migrations/20261229100000_meeting_notes.sql) and `public.apply_changes` in [20270103090000_ready_by_shares.sql](../../../supabase/migrations/20270103090000_ready_by_shares.sql).

## Desired End State

- The List tab has a **Projects** row. It opens your projects grouped by goal, each with its health and a one-line reason.
- A project has a name, an optional deadline and an optional goal. Its screen shows its tasks, takes captures straight into the project, and adds existing tasks.
- A goal has a name, an optional target date and its projects, headed by a count such as "3 projects · 1 at risk".
- The task screen has a Project picker. Subtasks follow their parent.
- An unmarked task in an active project counts as important everywhere, and the task screen says why.
- Today shows a card when a project is at risk or stalled.
- All of it works offline and syncs to every device.

Verify with the unit tests, the pgTAP tests and the manual steps of each phase.

### Key Discoveries:

- `apply_changes` returns rows for the changes sent, so a project whose last completion moved arrives with the fetch that follows ([sync-engine.ts](../../../src/lib/sync-engine.ts), `runOnce`).
- `tasks` has column-limited update grants, so a new client-writable column needs its own `grant update` (as `meeting_note_id` did).
- `mark_task_has_time` in [20261231090000_learned_estimates_fixes.sql](../../../supabase/migrations/20261231090000_learned_estimates_fixes.sql) is the pattern for a server-kept value set by a trigger.
- `promiseStatus` treats "no good case within 8 weeks" as at risk. A project due in five months must not inherit that ([ready-by.ts](../../../src/lib/ready-by.ts)).
- Repeat copies are built in `nextCopy` on the device. A field not named there is lost on the next copy.
- Two sync tests list every entity by name: `sync-api.test.ts:138` and `sync-engine.test.ts:198`.

## What We're NOT Doing

- No AI linking of tasks to projects, and no typed shortcut in the capture line (decided). Tasks captured elsewhere, meetings included, join a project when you link them.
- A list is not a project, and a list has no default project (decided).
- No health label for goals (decided). A goal shows counts of its projects.
- Completing a project never completes, moves or deletes its tasks (decided).
- No date for a project without a deadline: it can be on track or stalled, never at risk.
- No change to the ready-by forecast of a single task, beyond the new importance rule.
- No push notification about project health, and no server-side health.
- No project name on task rows, and no filter by project in Views.
- No percentage or progress bar, and no project history. Reports are S-26.
- No project templates (FR-018, parked) and no nested projects.

## Implementation Approach

1. Store projects and goals as two more synced entities, plus `tasks.project_id`. A trigger keeps `projects.last_completed_at`.
2. Work out health with pure functions: a group forecast in `forecast.ts`, and the label with its reason in `projects.ts`.
3. Build the screens on both.
4. Then feed "in an active project" into `quadrantOf` through one value the sync engine derives for each task, so none of its callers change.
5. Add the card on Today.

Priority comes after the screens so that its effect on your plans can be checked, and reverted, on its own.

## Critical Implementation Details

- **Timing & lifecycle:** apply the migration to production before the web build that uses it ships. A device that asks for a table or column the server lacks fails its whole sync.
- **State sequencing:** a task may reach the server before its project, because there is no foreign key. The trigger must therefore also run when a project is inserted, or a completion that arrived first is missed.

## Phase 1: Data and sync

### Overview

Projects, goals and the task link are stored, merged and synced. No screens.

### Changes Required:

#### 1. Migration

**File**: `supabase/migrations/20270104090000_projects_goals.sql` (new)

**Intent**: Add goals, projects and the task's project, following folders and lists. Keep each project's last completion on the server.

**Contract**:

- `public.goals`: `id`, `owner_id`, `name` (not blank), `target_on date null`, `completed_at`, `deleted_at`, the two stamp columns, `created_at`, `updated_at`.
- `public.projects`: the same shape with `goal_id uuid null`, `deadline_on date null`, and:
  - `started_at timestamptz not null`: when the project was created or last reopened, sent by the device. The stalled clock starts here.
  - `last_completed_at timestamptz null`: server-kept, never written by a client.
- `public.tasks.project_id uuid null`, with an index where it is not null and `grant update (project_id)` to `authenticated`.
- No foreign keys on `goal_id` and `project_id`. An unknown or deleted target reads as none.
- RLS on both tables with select, insert and update policies on `owner_id = (select auth.uid())`. No delete. Column-limited insert and update grants that leave out `last_completed_at`. An index on `(owner_id, updated_at)` and the usual `set_updated_at` trigger.
- `sync.apply_goal_change(change jsonb)` and `sync.apply_project_change(change jsonb)`, modelled on `sync.apply_list_change`:
  - A blank name keeps the previous one; a new row without a name is "Untitled".
  - A new project without `started_at` uses the change's `edited_at`.
  - A change from the AI is refused with `22023`.
- `sync.apply_task_change` redefined with `project_id` as an allowed field, cleaned with `sync.uuid_or_null`. The AI may not set it (`22023`).
- `public.apply_changes` redefined with `'goal'` and `'project'` branches and result keys.
- Same revokes and grants as the other `sync` functions.

**Last completion**:

- It is the newest `completed_at` among the project's tasks that are completed and not deleted, subtasks included.
- A subtask belongs to its parent's project while the parent is not deleted. Its own `project_id` counts only when it has no such parent.
- Triggers recompute it after a task is inserted, or its `completed_at`, `deleted_at`, `project_id` or `parent_id` changes, for the old and the new project. They also do so after a project is inserted.
- The trigger function is `security definer`, touches only projects of the task's owner, locks the project row before it reads, and writes only when the value changes. Nobody can execute it directly.

#### 2. pgTAP

**File**: `supabase/tests/projects_goals.test.sql` (new)

**Intent**: Prove access, merging and the last completion.

**Contract**:

- RLS is on for both tables, another owner's rows are hidden, and there is no hard delete.
- One batch can carry a task, its project and its goal in any order.
- Names, deadline and goal merge per field; a blank name is ignored; an AI change to a project, a goal or `project_id` is refused with `22023`.
- A client can't write `last_completed_at`.
- `last_completed_at` follows: completing, reopening and deleting a task; moving it to another project (both projects change); completing a subtask of a project task; a completed task that arrives before its project.
- Another owner's task pointing at the project changes nothing.

#### 3. Entities

**Files**: `src/lib/projects.ts` (new), `src/lib/tasks.ts`

**Intent**: The device model of goals and projects, and the task's link.

**Contract**:

- `projectEntity` and `goalEntity` follow `listEntity`: `expandName`, deleted rows kept 7 days, completed rows kept.
- `Project` has `id`, `name`, `goalId`, `deadlineOn`, `startedAt`, `lastCompletedAt`, `completedAt`, `deletedAt` and the stamps. `lastCompletedAt` is not in `fieldToKey`.
- `Task` gains `projectId`, wired through `TaskFields`, `TaskRow`, `fromRow`, `create`, `normalise`, `columns` and `FIELD_TO_KEY`. `mayApply` refuses it from the AI.
- `projectOf(task, taskById, projects)` returns the task's live project, through its live parent when it is a subtask. A project is active when it is neither deleted nor completed.

#### 4. Sync wiring

**Files**: `src/lib/sync-model.ts`, `src/lib/entities.ts`, `src/lib/sync-engine.ts`, `src/hooks/use-tasks.ts`, `src/lib/__tests__/sync-api.test.ts`, `src/lib/__tests__/sync-engine.test.ts`

**Intent**: Register both entities and expose the rows and actions.

**Contract**:

- `ENTITIES` gets `goal` and `project` after `tag` and before `task`. State gains `goals` and `projects`.
- `createProject({ name, goalId?, deadlineOn? })` and `createGoal({ name, targetOn? })` resolve with the id. `createProject` sets `started_at`.
- `updateProject`, `updateGoal`, `completeProject`, `completeGoal`, `removeProject`, `restoreProject`, `removeGoal`, `restoreGoal`.
- `reopenProject(id)` clears `completed_at` and sets a new `started_at`. Undo of a completion only clears `completed_at`, so it doesn't restart the stalled clock. `reopenGoal(id)` clears `completed_at`.
- Deleting is one change, as with tags: tasks and projects keep their link, so Undo restores everything, including completed tasks this device no longer holds.
- `linkTasks(taskIds, projectId | null)` stores all links as one step (`enqueueMany`).
- `CaptureInto` gains `projectId`.
- `nextCopy` copies `project_id` as the owner's field on the top-level copy.

#### 5. Unit tests

**Files**: `src/lib/__tests__/projects.test.ts` (new), `src/lib/__tests__/sync-engine.test.ts`, `src/lib/__tests__/tasks.test.ts`

**Intent**: Cover the merge rules, the project a task belongs to, and every action.

**Contract**: Includes a subtask with its own old `project_id` following its parent; a deleted project reading as none; delete and Undo keeping all links; reopen restarting the clock and Undo not; a repeat copy staying in the project; a task stored by an older release having no project.

### Success Criteria:

#### Automated Verification:

- Migrations apply cleanly: `npm run db:reset`
- Database tests pass: `npm run test:db`
- Unit tests pass, sync tests included: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

**Implementation Note**: No manual step in this phase; go on once the checks pass.

---

## Phase 2: Health rules

### Overview

Pure functions that say when a project's remaining work will be done, and what its health is.

### Changes Required:

#### 1. Group forecast

**File**: `src/lib/forecast.ts`

**Intent**: Answer "when will all of this project's open work be done?" with the same day-by-day simulation as a single task.

**Contract**: `forecastGroup(members, deadline, ctx, dueOf)` returns `{ early: string | null; late: string | null }`. Null means past the 56-day horizon.

- **Members** are the project's open tasks that don't wait on anyone. A subtask is left out when its parent is a member, because the parent's effort covers it. An open subtask of a completed or waiting parent is a member itself.
- **Effort** is the sum of `ctx.effort` over the members. Each one arrives on its own start date.
- **Work ahead** is everything `workAhead` would put before any member, each task once, from its earliest day. Members and their own subtasks are never counted as ahead.
- **Deadlines order the work.** For the comparison inside a quadrant, a task's due date is the earlier of its own and its active project's deadline (`dueOf`). An undated task of a project due sooner therefore counts as ahead, so two projects can't both claim the same free hours.
- A member set at a time on a later day adds no effort, and the group is not ready before that day.
- Capacity, meeting load, the good case and the bad case are the ones already in the context. The simulation loop is shared with `readyOn`, not copied.
- `forecastFor` gives the same answers as before.

#### 2. Health

**File**: `src/lib/projects.ts`

**Intent**: Turn a project, its tasks and the forecast into one label with a reason.

**Contract**: `projectHealth(...)` returns null for a completed or deleted project, otherwise `{ label: 'on-track' | 'at-risk' | 'stalled', tight, idleDays, openCount, waitingOn, reason }`.

- **Idle days** are calendar days in the device's time zone from the latest of `startedAt`, `lastCompletedAt` and the newest completion of a project task held on the device, up to today.
- **At risk**, checked first, needs a deadline and at least one open task. It applies when any of these holds:
  - Today is after the deadline.
  - The good case ends after the deadline.
  - The good case is past the horizon and the deadline is within it.
  - A task waits on someone, and today is the last work day before the deadline or later.
- **Stalled** applies when it is not at risk and idle days are 14 or more.
- **On track** is everything else. `tight` is set when only the bad case misses the deadline. Finishing on the deadline day is on time.
- A deadline past the horizon whose work also ends past the horizon can't be checked. The project is on track with the reason "Too far ahead to check".
- The good and bad case are only computed for projects with a deadline and open work.

Reason texts, which the screens show as they are:

| Case | Text |
| --- | --- |
| At risk | `Finishes Wed 4 Feb, deadline Fri 30 Jan` |
| At risk and idle 14 days or more | the text above, then ` · nothing done for 20 days` |
| At risk, past the horizon | `More than 8 weeks of work, deadline Fri 30 Jan` |
| At risk, deadline passed | `Deadline Fri 30 Jan has passed` |
| At risk, waiting | `Waits on Anna, deadline Fri 30 Jan` |
| Stalled | `Nothing done for 20 days` |
| Tight | `Tight: could finish Tue 3 Feb, deadline Fri 30 Jan` |
| On track, deadline | `Finishes Wed 28 Jan, deadline Fri 30 Jan` |
| On track, waiting | the text for its case, then ` · 1 task waits on Anna` |
| No open tasks | `No open tasks`, and when stalled ` · nothing done for 20 days` |
| On track, no deadline | `4 open tasks` |

The last work day before a date comes from one helper shared with `promiseStatus`.

#### 3. Hook

**Files**: `src/hooks/use-project-health.ts` (new), `src/hooks/use-forecast.ts`

**Intent**: One `(project) => health` lookup for all screens, on the inputs the ready-by forecast uses.

**Contract**: `useProjectHealth(now, todayPlan?)`. It builds the forecast context only when a project needs it, remembers each answer until the inputs change, and shares the input code with `useForecast`.

#### 4. Unit tests

**Files**: `src/lib/__tests__/forecast.test.ts`, `src/lib/__tests__/projects.test.ts`

**Intent**: Pin every rule with named cases.

**Contract**: Includes the decided counterexamples (dates use the 2026 calendar, where 30 January is a Friday):

- A project created on 1 March with no completions is on track on 14 March and stalled on 15 March. Reopening restarts the count.
- Good case Wed 28 Jan and bad case Tue 3 Feb, deadline Fri 30 Jan: on track and tight. A good case of Mon 2 Feb is at risk. A good case on Fri 30 Jan itself is not.
- Idle 20 days and missing the deadline: at risk, with "nothing done for 20 days" in the reason.
- All tasks done 20 days ago: stalled with "No open tasks". Done yesterday: on track with "No open tasks".
- Only a task waiting on Anna, deadline Fri 30 Jan: on track on Wed 28 Jan, at risk on Thu 29 Jan. With a Monday deadline, at risk from the Friday before.
- Ten undated one-hour tasks on days with 3 free hours are done on day 4, not day 1.
- Two projects with undated work: the one due sooner delays the other, not the reverse.
- A deadline five months away with ten weeks of work is on track, not at risk.
- A completed subtask counts as activity in its parent's project.
- Existing `forecastFor` tests pass unchanged.

### Success Criteria:

#### Automated Verification:

- Forecast and health unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`

**Implementation Note**: No manual step in this phase; go on once the checks pass.

---

## Phase 3: Screens and linking

### Overview

Create projects and goals, put tasks in them, and see their health.

### Changes Required:

#### 1. Projects screen

**Files**: `src/app/projects/index.tsx` (new), `src/app/(tabs)/list.tsx`, `src/components/project-row.tsx` (new)

**Intent**: List projects by goal with their health, and create projects and goals.

**Contract**:

- The List tab gets a "Projects" row below "Meetings", with the number of active projects.
- Each goal is a section with its name (opens the goal), target date and a count such as "3 projects · 1 at risk · 1 stalled". Goals come by target date, undated last, then by name. "No goal" comes last.
- Inside a section, at risk comes first, then stalled, then on track; ties by deadline (none last), then name.
- `ProjectRow` shows the name, the health label and the reason. The label is always words, never colour alone; at risk and stalled use the accent colour.
- A completed goal still heads its active projects, marked "Completed". Other completed goals and completed projects are in a collapsed "Completed" section.
- "+ New project" (name, optional deadline and goal) and "+ New goal" (name, optional target date) open inline, as on the List tab.

#### 2. Project screen

**Files**: `src/app/projects/[id].tsx` (new), `src/components/add-tasks.tsx` (new), `src/components/task-screen.tsx`, `src/components/capture-bar.tsx`

**Intent**: Work inside one project.

**Contract**:

- The header shows the name, goal, deadline, health label and reason, and Edit (name, deadline, goal, delete).
- Open tasks are listed as in a list, then those completed in the last 7 days. Subtasks show under their parent's progress, not as rows of their own, unless their parent is completed.
- Capturing here puts the task in the project, in the Inbox unless `~list` says otherwise. `TaskScreen` and `CaptureBar` take a `projectId`.
- "Add tasks" lists open top-level tasks that are not in this project, with a text filter and checkboxes. A task in another project shows that project's name. One tap on "Add 3 tasks" links them, and a toast offers Undo, which puts each task back where it was.
- With no open tasks it shows "No open tasks" with "Complete project" and "Add tasks".
- "Complete project" completes at once when nothing is open. Otherwise it asks: "3 tasks are still open. They stay open, without the project's priority." Undo follows either way.
- A completed project shows "Completed" and a Reopen button.
- Deleting shows an Undo toast. The tasks stay, without a project.
- An unknown id shows "Project not found", as lists do.

#### 3. Goal screen

**File**: `src/app/goals/[id].tsx` (new)

**Intent**: One goal with its projects.

**Contract**: Name, target date, the count line and the projects as `ProjectRow`. Edit, Complete, Reopen and Delete work as for a project. Completing a goal with active projects asks first, and the projects stay active. Deleting a goal moves its projects under "No goal".

#### 4. Task screen

**Files**: `src/app/task/[id].tsx`, `src/components/date-fields.tsx` (new, moved out of the task screen)

**Intent**: Set a task's project by hand.

**Contract**:

- A Project section below List: "None", then active projects by name. The task's current project is listed even when completed.
- A subtask shows "Project: Office move, from its parent" without a picker.
- Saving sends `project_id` only when you changed it, as with the other fields.
- `DateFields` becomes a shared component with an option to hide the time, used for deadlines and target dates.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Create a goal and two projects, link tasks in all three ways, and see each task in its project
- A deadline that is too close shows At risk with a believable finish date; a later one shows On track
- Completing a project with open tasks asks first, leaves the tasks open, and Undo brings it back
- Deleting a project and tapping Undo restores all its tasks
- With the network off, a new project with a captured task shows at once and syncs once back online
- Screens read well at iPhone width, in light and dark

**Implementation Note**: Pause for manual confirmation before Phase 4.

---

## Phase 4: Project tasks count as important

### Overview

Build the PRD rule that a task tied to an active project is important. Your own mark always wins.

### Changes Required:

#### 1. Priority rule

**Files**: `src/lib/priority.ts`, `src/lib/tasks.ts`

**Intent**: Let an unmarked task take its importance from an active project.

**Contract**:

- `PriorityInput` gains an optional `inActiveProject?: boolean`. Important is the task's own mark when it has one (Yes or No), otherwise `inActiveProject === true`.
- `PriorityResult` gains `importantReason: 'marked' | 'project' | null`.
- `Task` gains an optional `inActiveProject`. It is derived, never stored, never sent and not in `columns`.

#### 2. Deriving it

**File**: `src/lib/sync-engine.ts`

**Intent**: Set the value in one place, so every caller of `quadrantOf` follows without change.

**Contract**: `compute()` sets `inActiveProject` on the tasks it exposes when `projectOf` gives an active project. It never reaches stored rows, the outbox or repeat copies, which keep the raw `important`. The device store is written from the rows, not from this state.

#### 3. Task screen

**File**: `src/app/task/[id].tsx`

**Intent**: Show why a task is important.

**Contract**: The priority line uses the project picked in the form, before saving. When importance comes from the project it reads "Q2 · Important, not urgent — in project Office move". The "Not set" choice stays.

#### 4. Unit tests

**Files**: `src/lib/__tests__/priority.test.ts`, `src/lib/__tests__/sync-engine.test.ts`, `src/lib/__tests__/week-plan.test.ts`, `src/lib/__tests__/overload.test.ts`

**Intent**: Pin the rule and its effect on the planners.

**Contract**:

- "Buy printer paper", unmarked and undated, is Q4 without a project and Q2 in an active one. Marked No, it stays Q4.
- Due today, it is Q1. In a completed or deleted project it goes back to its own mark.
- A subtask follows its parent's project.
- The week plan proposes an undated project task for best hours, and no longer suggests deleting it. Overload offers it for deferral after Q4 and Q3 tasks.
- Stored rows and queued changes never contain `inActiveProject`.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- Linking an unmarked task moves it from Q4 to Q2 on its row, in the matrix and in the week plan
- Marking it No, or completing the project, moves it back
- Today's approved plan keeps its order after a task in it is linked

**Implementation Note**: Pause for manual confirmation before Phase 5.

---

## Phase 5: Card on Today

### Overview

Bring projects in trouble to you.

### Changes Required:

#### 1. Selection

**File**: `src/lib/projects.ts`

**Intent**: Pick what the card lists.

**Contract**: `projectsInTrouble(projects, health)` returns at-risk projects by deadline, then stalled ones by most idle days; ties by name. Tight and on-track projects are left out.

#### 2. Card

**Files**: `src/components/project-card.tsx` (new), `src/app/(tabs)/index.tsx`

**Intent**: List them on Today in the style of `PromiseCard`, right below it.

**Contract**:

- Headline: "1 project at risk", "2 projects stalled" or "3 projects: 1 at risk, 2 stalled". Only the headline has the alert role.
- Each project shows its name and reason, and opens on tap. After three, "2 more" opens the projects screen.
- Renders nothing when no project is in trouble.
- Uses Today's existing plan through `useProjectHealth(now, plan)`.

#### 3. Unit tests

**File**: `src/lib/__tests__/projects.test.ts`

**Intent**: Cover the selection and headline.

**Contract**: Order, ties, completed and deleted projects left out, and each headline form.

### Success Criteria:

#### Automated Verification:

- Unit tests pass: `npm test`
- Database tests pass: `npm run test:db`
- Type checking passes: `npm run typecheck`
- Linting passes: `npx expo lint`
- Web build succeeds: `npm run build:web`

#### Manual Verification:

- An at-risk project appears on Today and leaves the card once its deadline is moved or its work is done
- Completing a task in a stalled project clears it from the card
- A project made on the iPhone Home Screen app shows on the web with the same health
- Today still scrolls and types smoothly with ten projects

---

## Testing Strategy

### Unit Tests:

- `projects.test.ts`: entities, which project a task belongs to, every health case and its boundary, reasons, card selection
- `forecast.test.ts`: group effort, work ahead, competing projects, the horizon
- `priority.test.ts` and the planners: importance from a project
- Sync engine: create, complete, reopen, delete, Undo, link, capture into a project, repeat copies

### Integration Tests:

- pgTAP for both tables, the redefined functions and the last completion

### Manual Testing Steps:

1. Create the goal "New office" and the project "Office move" with a deadline in two weeks; add five tasks of known length and check the finish date by hand.
2. Move the deadline to tomorrow and follow the project to At risk and onto Today.
3. In local Studio, set `started_at` and `last_completed_at` 14 days back and reload; the project shows Stalled. Complete a task; it clears.
4. Complete the project with tasks still open, then Undo.

## Performance Considerations

Today recomputes every minute. Only projects with a deadline and open work are forecast, and they share one forecast context. Group the tasks by project once per change of inputs, not once per project. The last-completion trigger reads one project's tasks through the new index.

## Migration Notes

- Two new, empty tables and one nullable column. Nothing to backfill, and no Edge Function deploy.
- Production order: take a backup per `ops/backup/`, run `npx supabase db push`, then merge to `main`. A human approves the merge.
- The first sync after the release refetches all tasks once, because the task columns changed.
- Rolling the web app back is safe: an older build ignores the tables and the column, and goes back to importance from marks only.
- Storage is tiny: one small row per project and goal, well within the Free plan. The nightly backup covers the new tables without a change.

## References

- Roadmap: `context/foundation/roadmap.md` (S-25); PRD FR-017 and Business Logic
- Prior slice: `context/archive/2026-12-21-ready-by-forecast/plan.md`
- Similar implementation: `src/lib/lists.ts`, `src/components/promise-card.tsx`, `src/hooks/use-forecast.ts`

## As built (implementation review, 2026-12-21)

These are the places where the code differs from the text above. All are intended. See `reviews/impl-review.md`.

- `forecastGroup(members, ctx, dueOf)` takes no deadline. `projectHealth` compares the good and bad cases with the deadline itself.
- `linkTasks` takes `{ taskId, projectId }[]`, not `(taskIds, projectId)`. It is still one `enqueueMany` step, and Undo can give each task back its own earlier project.
- `nextCopy` copies `project_id` onto the top-level copy only. Subtask copies follow their parent (review F1, fixed).
- Two reason texts were added to the table:
  - `Deadline Fri 30 Jan`: all open work waits on someone and the last work day before the deadline hasn't come.
  - `Tight: could take more than 8 weeks, deadline …`: the bad case is past the horizon and the deadline is within it.
- A member set at a time today, when today has no work time left, holds the group like one set on a later day.
- The Projects and Goal screens also have the capture bar. Captures there go to the Inbox with no project.
- The task screen hides the Project section when there are no projects to choose from.
- Copy the plan didn't spell out: the goal-completion question ("N projects are still active. They stay active."), "Goal not found", "No projects yet", and "(completed)" after a completed project in the picker.
- `tasks_parent_idx` was added beside `tasks_project_idx`, for the last-completion trigger.
- **Locking (review F2):** the migration comment says the id-ordered locks mean the project refreshes "can't deadlock". That holds only between `sync.refresh_projects` calls. The task trigger locks a task and then its projects, while `sync.apply_project_change` locks the project first. So two batches syncing the same task and project at the same moment could deadlock. Postgres then aborts one batch. PostgREST answers with a 5xx, which the sync engine retries instead of quarantining. Narrow the comment in the next migration that redefines these functions.

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Data and sync

#### Automated

- [x] 1.1 Migrations apply cleanly — 41a5a17
- [x] 1.2 Database tests pass — 41a5a17
- [x] 1.3 Unit tests pass, sync tests included — 41a5a17
- [x] 1.4 Type checking passes — 41a5a17
- [x] 1.5 Linting passes — 41a5a17

### Phase 2: Health rules

#### Automated

- [x] 2.1 Forecast and health unit tests pass — bbf2974
- [x] 2.2 Type checking passes — bbf2974
- [x] 2.3 Linting passes — bbf2974

### Phase 3: Screens and linking

#### Automated

- [x] 3.1 Unit tests pass — a9f8338
- [x] 3.2 Type checking passes — a9f8338
- [x] 3.3 Linting passes — a9f8338
- [x] 3.4 Web build succeeds — a9f8338

#### Manual

- [x] 3.5 Create a goal and two projects, link tasks in all three ways, and see each task in its project — a9f8338
- [x] 3.6 A deadline that is too close shows At risk with a believable finish date; a later one shows On track — a9f8338
- [x] 3.7 Completing a project with open tasks asks first, leaves the tasks open, and Undo brings it back — a9f8338
- [x] 3.8 Deleting a project and tapping Undo restores all its tasks — a9f8338
- [x] 3.9 With the network off, a new project with a captured task shows at once and syncs once back online — a9f8338
- [x] 3.10 Screens read well at iPhone width, in light and dark — a9f8338

### Phase 4: Project tasks count as important

#### Automated

- [x] 4.1 Unit tests pass — 32363b4
- [x] 4.2 Type checking passes — 32363b4
- [x] 4.3 Linting passes — 32363b4
- [x] 4.4 Web build succeeds — 32363b4

#### Manual

- [x] 4.5 Linking an unmarked task moves it from Q4 to Q2 on its row, in the matrix and in the week plan — 32363b4
- [x] 4.6 Marking it No, or completing the project, moves it back — 32363b4
- [x] 4.7 Today's approved plan keeps its order after a task in it is linked — 32363b4

### Phase 5: Card on Today

#### Automated

- [x] 5.1 Unit tests pass — 938ebc1
- [x] 5.2 Database tests pass — 938ebc1
- [x] 5.3 Type checking passes — 938ebc1
- [x] 5.4 Linting passes — 938ebc1
- [x] 5.5 Web build succeeds — 938ebc1

#### Manual

- [x] 5.6 An at-risk project appears on Today and leaves the card once its deadline is moved or its work is done — 938ebc1
- [x] 5.7 Completing a task in a stalled project clears it from the card — 938ebc1
- [x] 5.8 A project made on the iPhone Home Screen app shows on the web with the same health — dfa495a
- [x] 5.9 Today still scrolls and types smoothly with ten projects — 938ebc1
