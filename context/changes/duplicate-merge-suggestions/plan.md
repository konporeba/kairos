# Duplicate Merge Suggestions Implementation Plan

## Overview

Roadmap S-16 (FR-006). When a newly captured task looks like one the owner already has (the same call arriving from a meeting and from a quick add, or a screenshot taken twice), the AI suggests merging them. Nothing merges until the owner taps Merge. The older task stays and takes everything the new one carried; one Undo puts both back. Email forwarding (S-13) was dropped, so the automatic sources are meetings (S-12), screenshots (S-14) and the owner's AI tools and chat (S-17, S-18); quick add is checked too.

## Current State Analysis

- Every new task goes through AI sort (`supabase/functions/ai-sort/sort.ts`): `sortOne` asks Jev (list, tags, priority) and Claude Haiku (`tidyTask`: title fix, keywords, research hint) in parallel, writes the decisions with `public.apply_ai_sort`, then `finish_ai_sort`. `sortOwnerTasks` is reused by read-photo (`read-photo/deps.ts:74`), the AI tools' and chat's shared deps (`_shared/agent-deps.ts`) and ai-preview, so a check added there covers every source. AI sort already waits for a photo capture's reading (`claim_ai_sort`, `20270118120000_photo_sort_wait.sql`), so screenshot tasks are compared with their read title.
- AI suggestions are `public.ai_changes` rows with `kind = 'suggested'`, `status` active → accepted | dismissed | superseded, synced to the device (`src/lib/ai-changes.ts`). The meeting import already writes suggestions that are about the task itself rather than a field ('keep', 'waiting_for'), shown as their own chip by `MeetingSuggestion` (`src/components/ai-suggestions.tsx:99`) on the task and in AI activity (`src/app/ai-activity.tsx:165`).
- Confidence bars learn per field group in `public.adjust_ai_thresholds` (`20261218090000_ai_threshold_learning.sql`, redefined in `20261219120000_ai_sort_review_fixes.sql`): it moves `auto_at` from undone or overwritten applied changes and from decided suggestions; `suggest_at` stays 0.67. A merge is only ever suggested, so its group needs its own rule on `suggest_at`.
- There is no text similarity in the database: only `unaccent` (`20270112090000_task_search.sql`). `pg_trgm` is available on the Supabase Free plan.
- Nine tables point at a task (`ai_changes`, `postponements`, reminder fires, `time_entries`, `ready_by_shares`, research runs, chat, `task_note_versions`, `task_attachments`, `photo_readings`), plus the task's own subtasks (`parent_id`) and checklist (a jsonb column). Attachment files are stored as `<owner>/<file id>` (`20270117100000_task_attachments.sql:75`), independent of the task, so moving one is a row update. Tasks, subtasks, time entries and attachments sync by `updated_at`, so changes the server makes reach every device on its next sync.
- A repeating task's next copy is a new task with `repeat_of` set (`20261226090000_repeating_tasks.sql`); its subtask copies carry `repeat_of` too.
- The device keeps deleted tasks for 7 days (`isCurrentTask`, `src/lib/tasks.ts`).

## Desired End State

A new top-level task that is very likely the same as an open task shows a chip: "Same as 'Call Anna about the offer'? · 86% sure · Merge · Not the same", on the task, with the "AI suggests" marker on its row, and in AI activity. Merge (online) folds the new task into the older one in one server transaction and returns to the older task with a toast "Merged into 'Call Anna about the offer' · Undo"; the older task shows "Also from: Weekly sync · 22 Dec" when the merged one came from a meeting. AI activity lists the merge with Undo, which restores the new task and moves everything back, unless the owner has since edited what moved. "Not the same" closes the suggestion and that pair is never suggested again; the owner's taps raise or lower the bar.

Verify: pgTAP and Deno tests for detection, merge and undo; jest for the device rules; manual captures at phone width on the local stack, then on production.

### Key Discoveries:

- `sortOne` is the one place every capture passes (`supabase/functions/ai-sort/sort.ts`, after `decide`), and only first sorts should be checked: `sortOwnerTasks(…, { force })` re-sorts on "Sort with AI".
- Suggestions about the task itself already exist ('keep'); `suggestionFresh` treats 'keep' as fresh while the task lives (`src/lib/ai-changes.ts`) — a merge suggestion needs both tasks live and open.
- `adjust_ai_thresholds` iterates a fixed array of field groups; a merge group is added there with a `suggest_at` rule.
- Moving attachments needs no Storage work (path has no task id).
- Tasks the device keeps after deletion are limited to 7 days; the "Also from" line needs merged tasks kept longer (they are small).

## What We're NOT Doing

- No scan of tasks already in Kairos ("Find duplicates"); only new captures are checked. Tasks brought in by the TickTick import (S-03) count as new captures then.
- No check of subtasks, completed or deleted tasks as candidates; no check of a new subtask or of a repeat copy (`repeat_of` set); no candidates from the same repeat chain.
- No re-check on "Sort with AI" (forced re-sort), on an edit, or after a "Not the same".
- No automatic merge, whatever the confidence; no merge offline.
- No merge sheet to pick fields: the older task's set fields always stay; only its empty fields are filled.
- Moved: notes, attachments, subtasks, checklist, logged time, the source. Not moved: postponements, note versions, research runs, chat conversations, ready-by shares, reminders and repeat rules of the new task; they stay with the deleted task and come back with Undo.
- No suggestion of more than one candidate per task.

## Implementation Approach

Detection runs inside AI sort as a third parallel step: the database returns a shortlist of at most 5 open top-level tasks with similar titles (trigram similarity, unaccented, lowercased), skipping the new task's own repeat chain and pairs already dismissed. With no shortlist there is no AI call. With one, Claude Haiku picks at most one task that is the same item, with a confidence; at or above the merge group's `suggest_at` (default 0.80), `public.suggest_merge` logs a suggestion row on the new task. A failure in this step is logged and skipped; it never fails the sort.

The merge is one security-definer function the owner calls online, `public.merge_tasks(p_change)`, which records exactly what it moved in `public.task_merges`; `public.undo_merge(p_merge)` reverses that record and refuses when the moved things changed since. Writes to tasks go through `sync.apply_task_change` as the owner (the owner confirmed), so stamps, sync and the device's merge rules stay consistent.

## Critical Implementation Details

- **Which task stays**: the one captured first (`captured_at`, then id), not "the candidate". A task captured offline yesterday may sync after today's, so the new task in the suggestion can be the older one.
- **Undo safety**: `undo_merge` compares the kept task's `field_edited_at` stamps for every field the merge wrote (notes, checklist, filled fields) and the moved rows' current owner task with the merge's record; any later change means refuse with a message, never a partial undo.
- **Stamps**: the merge writes with an `edited_at` after every stamp either task has (as `apply_ai_sort` does), so a device clock running ahead cannot make the merge lose to an older edit.

## Phase 1: Spotting duplicates

### Overview

New captures get a merge suggestion when Claude finds an open task that is the same item; the owner's Merge and "Not the same" taps move the bar.

### Changes Required:

#### 1. Candidates, suggestion and learning

**File**: `supabase/migrations/<ts>_merge_suggestions.sql` (new)

**Intent**: Add trigram search, the shortlist, the suggestion writer and the merge group's learning.

**Contract**:
- `create extension if not exists pg_trgm with schema extensions`; a GIN trigram index on `extensions.unaccent(lower(title))` for open top-level tasks (immutable wrapper function if `unaccent` isn't immutable).
- `public.merge_candidates(p_owner uuid, p_task uuid, p_limit int default 5)` → `(id, title, notes_head, due_date, captured_at, similarity)`: open (`completed_at`, `deleted_at` null), top-level (`parent_id` null), not `p_task`, not in `p_task`'s repeat chain (walk `repeat_of` both ways), not a pair with a dismissed merge suggestion (either direction), similarity ≥ 0.3 on title (or raw input), best first. Service role only.
- `public.suggest_merge(p_owner, p_task, p_into, p_confidence, p_model)`: refuses when either task isn't open and top-level, or the pair was dismissed; supersedes an active merge suggestion on `p_task`; inserts `ai_changes (row_id = p_task, field = 'merge', kind = 'suggested', before = null, after = {"into": p_into, "title": <its title>}, confidence, model)`. Service role only.
- `adjust_ai_thresholds` redefined with a `merge` group: `suggest_at` default 0.80; among the last 10 decided merge suggestions since the last move, 3 or more dismissed raise `suggest_at` by 0.03 (at most 0.95), 9 or more accepted lower it by 0.03 (at least 0.70); logged in `ai_threshold_changes` as the other groups are.

#### 2. The check in AI sort

**Files**: `supabase/functions/ai-sort/sort.ts`, `supabase/functions/ai-sort/deps.ts`, `supabase/functions/_shared/claude.ts`, `supabase/functions/ai-sort/sort_test.ts`

**Intent**: In `sortOne`, for a first sort of a top-level, non-repeat task, fetch the shortlist and, when not empty, ask Claude which (if any) is the same item; write the suggestion when the confidence reaches the merge bar. Runs in parallel with Jev and tidy; its failure is logged and ignored.

**Contract**: `SortDeps` gains `candidates(owner, taskId) → Candidate[]`, `matchDuplicate(input) → { into: string | null, confidence: number, model } | null` and `suggestMerge(owner, taskId, into, confidence, model)`; `context()` returns the merge band. `TASK_COLUMNS` adds `parent_id, repeat_of`. `matchDuplicate` is a Claude Haiku call with a structured answer: the new task (title, raw input, first 500 characters of notes, due date) and the candidates (id, title, notes head, due date); "same item" means the same action on the same thing, not just the same person or topic ("Send Q1 report" ≠ "Send Q2 report"); an id outside the candidates is ignored.

### Success Criteria:

#### Automated Verification:

- `npm run test:db` passes (new `supabase/tests/merge_suggestions.test.sql`: shortlist skips completed, deleted, subtasks, the repeat chain and dismissed pairs; `suggest_merge` supersedes and refuses closed tasks; learning moves `suggest_at` both ways; service role only; no tool tokens)
- `npm run test:functions` passes (sort tests: no shortlist → no Claude call; a match at or above the bar → suggestion; below → none; forced re-sort, subtask and repeat copy → no check; a failing check still sorts)
- `npx expo lint`, `npm run typecheck`, `npm test` pass

#### Manual Verification:

- Locally, quick add "call Anna about the offer", then "Call Anna re the offer": the second gets one merge suggestion (seen in the database); "Send Q2 report to Anna" next to "Send Q1 report to Anna" gets none

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Merge and Undo on the server

### Overview

One owner call merges the pair as the suggestion describes; another undoes it while it is safe.

### Changes Required:

#### 1. Merge record, merged-into link, merge and undo

**File**: `supabase/migrations/<ts>_merge_tasks.sql` (new)

**Intent**: The merge as one transaction, recorded so it can be undone exactly.

**Contract**:
- `tasks.merged_into uuid` (no foreign key, like `parent_id`): set on the merged task by `merge_tasks` only; `sync.apply_task_change` never takes it from a device.
- `public.task_merges (id, owner_id, kept_id, merged_id, change_id, moved jsonb, merged_at, undone_at)`: RLS owner select plus the restrictive "no tool tokens" policy; writes only through the functions. `moved` holds the moved attachment, subtask and time-entry ids, the checklist items added, the kept task's notes before, and each filled field's before value and stamp.
- `public.merge_tasks(p_change uuid) returns jsonb` (authenticated, owner of the suggestion): the suggestion must be an active 'merge' row and both tasks open; the kept task is the one captured first. In one transaction:
  - fill the kept task's empty due date (with time), start date (with time and duration), list, important, urgent, project and waiting-for (with its follow-up) from the other, as the owner's edits;
  - append to the kept task's notes "Merged from “<title>”:" and the other's notes (title alone when it has none), keeping a note version, within the notes limit (cut the appended part, never the kept text);
  - add the other's checklist items whose text isn't already there;
  - move its subtasks (`parent_id`), attachments (`task_id`) and time entries (`task_id`);
  - set its `merged_into`, delete it (`deleted_at`) as the owner's edit;
  - mark the suggestion accepted and close other active merge suggestions on either task;
  - insert the `task_merges` row; return `{merge_id, kept_id, merged_id}`.
- `public.undo_merge(p_merge uuid) returns jsonb` (authenticated, owner): refuses (errcode 55000, "Changed since the merge") when the merge is undone already, the kept task was deleted, a filled field, the notes or the checklist was edited after the merge, or a moved row now belongs elsewhere or was deleted; otherwise restores the fields, notes (with a version) and checklist, moves the rows back, clears `merged_into`, restores the merged task and stamps `undone_at`. The suggestion stays accepted (no re-suggesting).

### Success Criteria:

#### Automated Verification:

- `npm run test:db` passes (new `supabase/tests/merge_tasks.test.sql`: the earlier-captured task stays even when it is the suggestion's own task; the kept task's set fields never change; empty ones are filled; notes appended within the limit with a version; checklist without repeats; subtasks, attachments and time move; the merged task is deleted with `merged_into`; a closed suggestion or task refuses; undo restores everything; undo after an edit of the kept notes, a filled field or a moved subtask refuses; another owner and tool tokens are refused)
- `npx expo lint`, `npm run typecheck`, `npm test` pass

#### Manual Verification:

- Locally, merging two tasks through the SQL functions and undoing it leaves both exactly as before (compared row by row)

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: Screens

### Overview

The owner sees, merges, declines and undoes merges in the app.

### Changes Required:

#### 1. The suggestion on the device

**Files**: `src/lib/ai-changes.ts`, `src/lib/__tests__/ai-changes.test.ts`

**Intent**: Treat 'merge' as a suggestion about the task itself: fresh while both tasks are live and open; the target id and title read leniently from `after`.

**Contract**: `MERGE_FIELD = 'merge'`, `mergeTarget(change) → { into, title } | null`; `suggestionFresh` for 'merge' needs the task and the target live and open; `isMeetingSuggestion` (renamed or widened) includes it so it gets its own chip.

#### 2. Merge, Undo and the merged-into link

**Files**: `src/lib/merge-api.ts` (new), `src/lib/tasks.ts`, `src/lib/sync-engine.ts`, tests

**Intent**: Call `merge_tasks` and `undo_merge` online, then sync; "Not the same" dismisses as any suggestion. Tasks carry `mergedInto` (server only, like `captureKind`); the device keeps a deleted task that has `mergedInto` set, so the kept task can name its second source.

**Contract**: `mergeTasks(changeId) → { mergeId, keptId } | string` (message), `undoMerge(mergeId) → null | string`; `taskEntity` gains `merged_into ↔ mergedInto` (never applied from the device), and its keep rule keeps merged tasks.

#### 3. Chip, toast, AI activity and "Also from"

**Files**: `src/components/ai-suggestions.tsx`, `src/app/ai-activity.tsx`, `src/components/task-source.tsx`, `src/app/task/[id].tsx`

**Intent**: The chip "Same as '<title>'? · n% sure · Merge · Not the same" (the title opens that task); offline it says "Merge needs a connection". After Merge: open the kept task and show "Merged into '<title>' · Undo". AI activity lists merges (from the accepted 'merge' suggestions and their `task_merges` row, read online) with Undo; a refused Undo shows the server's message. The kept task's source box adds "Also from: <meeting label> / a photo / <merged title>" for each task merged into it.

**Contract**: the merges list in AI activity is read online (`task_merges`, last 30 days), not synced.

### Success Criteria:

#### Automated Verification:

- `npx expo lint`, `npm run typecheck`, `npm test`, `npm run build:web` pass

#### Manual Verification:

- At phone width: a duplicate quick add shows the chip on the task and in AI activity; "Not the same" removes it for good; Merge opens the older task with the toast, its notes, checklist, subtasks and attachments include the merged ones, and the meeting source shows as "Also from"
- Undo from the toast and from AI activity puts both tasks back; after editing the kept task's notes, Undo says it changed since
- Offline, the chip says Merge needs a connection

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Production

### Overview

Ship it and check it with real captures.

### Changes Required:

#### 1. Deploy and record

**Intent**: Push the two migrations (`npx supabase db push`), deploy `ai-sort`, `read-photo`, `kairos-mcp`, `task-chat` and `ai-preview` (every function that bundles `ai-sort/sort.ts`), merge to `main` (CI deploys the web app). Record in `context/foundation/infrastructure.md` (Operational Story: "Duplicate merges (S-16)": `pg_trgm`, one Claude Haiku call only when a shortlist exists, `task_merges`) — no new secret, job or table outside RLS.

### Success Criteria:

#### Automated Verification:

- CI is green on the merge, and the deployed build shows the new version on Account
- The `ai-sort` job keeps writing `ok` runs in `job_runs`

#### Manual Verification:

- A meeting item that repeats a task you already have gets "Same as …?", and Merge keeps the older task with the meeting under "Also from"
- A screenshot of something already on your list gets the suggestion after its reading
- "Not the same" on a real pair never comes back; Undo from AI activity works the next day

**Implementation Note**: After automated verification passes, pause for the owner's confirmation of the real-capture checks.

---

## Testing Strategy

### Unit Tests:

- Shortlist rules (open, top-level, not the repeat chain, not dismissed), similarity cut-off.
- `sortOne` with fake providers: no shortlist → no call; match at, above and below the bar; id outside the shortlist ignored; failure doesn't fail the sort; forced sort, subtask and repeat copy skipped.
- Device: freshness of a merge suggestion, target parsing, `mergedInto` kept and never sent.

### Integration Tests:

- pgTAP: merge and undo end to end, including the refusal cases and the owner and tool-token boundaries.

### Manual Testing Steps:

1. Quick add a task, then the same task in other words: the chip appears within about 10 seconds.
2. Merge it; check notes, checklist, subtasks, attachments, logged time and "Also from".
3. Undo from AI activity; both tasks are back exactly.
4. Add "Send Q2 report" next to "Send Q1 report": no chip.

## Performance Considerations

The shortlist is one indexed query per new task; Claude is called only when it finds something, so most captures cost nothing extra. Free plan: no new job, no new storage, a few small rows per merge.

## Migration Notes

Both migrations add only (a column, a table, functions, an extension and an index); no data changes. Existing tasks are never checked.

## References

- AI sort: `supabase/functions/ai-sort/sort.ts`, `supabase/migrations/20261217120000_ai_sort.sql`
- Suggestion rows and chips: `supabase/migrations/20261229100000_meeting_notes.sql:530`, `src/components/ai-suggestions.tsx:99`
- Learning: `supabase/migrations/20261218090000_ai_threshold_learning.sql`
- Attachments: `supabase/migrations/20270117100000_task_attachments.sql`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Spotting duplicates

#### Automated

- [x] 1.1 `npm run test:db` passes (merge suggestion tests) — fd9c64b
- [x] 1.2 `npm run test:functions` passes (sort tests) — fd9c64b
- [x] 1.3 `npx expo lint`, `npm run typecheck`, `npm test` pass — fd9c64b

#### Manual

- [x] 1.4 A duplicate quick add gets one suggestion; Q1 vs Q2 gets none — fd9c64b

### Phase 2: Merge and Undo on the server

#### Automated

- [x] 2.1 `npm run test:db` passes (merge and undo tests) — bb25a25
- [x] 2.2 `npx expo lint`, `npm run typecheck`, `npm test` pass — bb25a25

#### Manual

- [x] 2.3 A merge and its undo locally leave both tasks exactly as before — bb25a25

### Phase 3: Screens

#### Automated

- [x] 3.1 `npx expo lint`, `npm run typecheck`, `npm test`, `npm run build:web` pass — cbbef0b

#### Manual

- [x] 3.2 Chip, Not the same, Merge with toast and "Also from" work at phone width — cbbef0b
- [x] 3.3 Undo from toast and AI activity works; refused after an edit — cbbef0b
- [x] 3.4 Offline, the chip says Merge needs a connection — cbbef0b

### Phase 4: Production

#### Automated

- [x] 4.1 CI green on the merge; the deployed build shows the new version — d67eb14
- [x] 4.2 `ai-sort` keeps writing ok runs — d67eb14

#### Manual

- [ ] 4.3 A real meeting duplicate merges with "Also from"
- [ ] 4.4 A real screenshot duplicate gets the suggestion
- [ ] 4.5 "Not the same" stays away; Undo works the next day
