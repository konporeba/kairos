# Stuck-Task Decisions Implementation Plan

## Overview

Roadmap S-21 (FR-029, FR-009). Once a task reaches its 3rd postponement, Kairos asks the owner to decide what to do with it: **Break down** (an AI proposal of subtasks the owner edits before saving), **Hand off** (waiting-for), **Book a slot**, **Delete**, or **Keep as is**. The decision is recorded, so the prompt comes back only after another postponement. On its own, the owner can ask for an AI breakdown on any task (FR-009). This also completes the weekly review's Slipped step (S-27), which today offers only Move to…, Delete and Open.

## Current State Analysis

- Postponements (S-06) are server-written rows; the device derives counts with pure selectors in `src/lib/postponements.ts`. `CHRONIC_AT = 3` ([postponements.ts:44](src/lib/postponements.ts#L44)) already marks chronic tasks and is documented as the S-21 threshold. The count only grows, so without a recorded decision a chronic task would be prompted forever.
- A postponement is created by `public.record_owner_postponement()` (trigger after update of `due_date`, latest version in `20261228120000_waiting_back_to_me.sql`) or by the nightly roll-over. A Move to… on the day of a roll-over replaces that roll-over instead of adding one. Waiting-for tasks are never rolled over or counted.
- Where postponement information shows today: `PostponeBadge` in `TaskRow`, `RolloverNote` under Today rows ([index.tsx:250](src/app/(tabs)/index.tsx#L250)) and plan slots ([plan-slot.tsx:107](src/components/plan-slot.tsx#L107)), `PostponeHistory` on the task screen ([task/[id].tsx:489](src/app/task/[id].tsx#L489)), and `WeeklyReviewSlipped` ([weekly-review-slipped.tsx](src/components/weekly-review-slipped.tsx)).
- Subtasks are one level deep: the task screen hides `TaskSubtasks` on a subtask ([task/[id].tsx:365](src/app/task/[id].tsx#L365)). `capture(text, tags, { listId, parentId })` adds one locally.
- Task fields sync through `sync.apply_task_change` (allow-list of fields; latest definition in `20270105090000_completion_estimates.sql`) and `taskEntity.fieldToKey` in `src/lib/tasks.ts`.
- AI-created tasks: meeting notes (S-12) insert tasks with `field_source = 'ai'` and an `ai_changes` row with `field = 'created'`, kind `applied`, a `batch_id`. `canUndo` / `untouchedByOwner` in `src/lib/ai-changes.ts` let Undo delete such a task while the owner has not worked on it.
- AI calls: edge functions under `supabase/functions/`, sharing `_shared/http.ts` (`adminClient`, `ownerOf`, `CORS`, `json`) and `_shared/claude.ts` (`createClaude`, `CLAUDE_MODEL = 'claude-haiku-5-5'`, structured output with zod, `ProviderError`). Read-only lookups go through `src/lib/ai-api.ts` with a timeout and a null on failure. `verify_jwt: false` per function in `supabase/config.jsonc`, with the caller checked in code.
- Day plan: a task with a start date and time on a day is a **fixed** slot ([day-plan.ts:196](src/lib/day-plan.ts#L196)).

## Desired End State

- A task with 3 or more postponements and no decision since its latest postponement shows a stuck prompt: a short "Stuck · decide" line under it on Today and in the day plan, a Stuck card on its task screen, and the decisions in the weekly review's Slipped step.
- The five choices work from every one of those places:
  - **Hand off**: a person and a follow-up (2/3/7 days or a date) make it a waiting-for task, which stops roll-overs.
  - **Book a slot**: a day, a time and a length set the start date and time. The due date moves to that day when it is earlier, which counts as an owner postponement.
  - **Delete**: deletes it and its subtasks, with Undo.
  - **Keep as is**: records the decision only.
  - **Break down**: opens the AI breakdown.
- After any decision except Delete, the prompt disappears and stays hidden until the task is postponed again.
- "Break down with AI" is available on every open task's screen. It shows an editable list of proposed steps. Saving creates them as subtasks, or as siblings when the task is itself a subtask, with the first step due on the task's due date. They are logged in `ai_changes` as one batch, and a toast offers Undo that removes the steps still untouched.
- If the AI is unavailable, the editor still opens empty with "Couldn't get a proposal — add the steps yourself", and the owner's steps save as owner tasks.

### Key Discoveries:

- `CHRONIC_AT` is the single threshold; the stuck rule reuses it ([postponements.ts:44](src/lib/postponements.ts#L44)).
- Postponement rows are written in an AFTER UPDATE trigger, i.e. after the device's save reaches the server. The device cannot know the final count of a save that moves the due date (see Critical Implementation Details).
- `ai_changes` rows are written only by the server; the device changes only their `status` ([ai-changes.ts](src/lib/ai-changes.ts) header).
- Meeting-note task creation is the pattern for AI-created tasks with `field_source = 'ai'` and a `created` log row (`20261229100000_meeting_notes.sql`, around line 512).

## What We're NOT Doing

- No second level of subtasks; a stuck subtask's steps become siblings under its parent.
- No change to how postponements are counted. Booking a slot that moves the due date counts like any owner move.
- No automatic breakdown, hand-off or booking. Every decision is the owner's tap, and the AI only proposes.
- No storing which subtask a sibling breakdown came from.
- No "hide for today" snooze. Keep as is is the only way to dismiss the prompt.
- No sending anything to the person a task is handed off to (PRD: the app never sends messages).
- No push notification for the stuck prompt. It appears in the app only.
- No re-sorting (`ai-sort`) of saved steps beyond what a new task already gets. If capture-time sorting applies to server-inserted tasks, it applies here; nothing new is added for it.

## Implementation Approach

The rule is a pure selector over tasks and postponements, like everything else in S-06. A decision is recorded as one owner field, `stuck_decided_at`, which syncs like any other task field, so decisions work offline. One shared `StuckDecisions` component holds the five choices and is placed on the task screen, under Today and plan rows (in a compact form) and in the Slipped step.

The breakdown follows the existing AI split. A read-only edge function proposes the steps, and a server RPC writes the saved steps together with their `ai_changes` log, because only the server writes that log. Saving needs a connection. If it fails, the edited proposal stays on screen with Retry, so nothing typed is lost.

## Critical Implementation Details

- **State sequencing (the decision stamp).** The device sets `stuck_decided_at` to the decision time. A Book-a-slot save also moves `due_date`, and the postponement it causes is created on the server *after* that timestamp, so a plain "postponed after the decision" rule would re-prompt immediately. To prevent that, `sync.apply_task_change` must stamp `stuck_decided_at = greatest(sent value, max(postponements.created_at) for the task)` once the row update and its triggers have run. When the update and the stamp run as separate statements inside the function, the AFTER row trigger has already inserted the postponement. On the device, the prompt hides from the moment the decision is saved locally, because the local stamp is newer than every postponement it knows about.
- **Book a slot and roll-over day.** When a task rolled over today is booked onto another day, the trigger rewrites today's roll-over (`rescheduled_at`) instead of adding a postponement. Both paths must end with the prompt hidden. Test both.
- **Undo of a breakdown batch.** Reuse `untouchedByOwner`: a saved step the owner has since completed, edited or given subtasks is kept. Steps are saved with `field_source = 'ai'` for every field, even ones the owner edited in the proposal, because the proposal as a whole is the AI's work that the owner approved. Edits made after saving are the owner's.

## Phase 1: Stuck rule and decisions on the task screen

### Overview

Add the decision field, the stuck rule and the shared decisions component, and place it on the task screen with Hand off, Book a slot, Delete and Keep as is. Break down appears as a disabled entry until Phase 4.

### Changes Required:

#### 1. Migration: decision stamp

**File**: `supabase/migrations/20270110090000_stuck_decisions.sql`

**Intent**: Add `tasks.stuck_decided_at`, owner-only, synced, and stamp it past the postponements a save causes.

**Contract**: `stuck_decided_at timestamptz null`, with a column comment. Add it to the `allowed` array in a new `create or replace` of `sync.apply_task_change`, starting from the definition in `20270105090000_completion_estimates.sql`. Reject it when `source = 'ai'`, like `board_status`. After the row update, when the change set it, run `update tasks set stuck_decided_at = greatest(stuck_decided_at, (select max(created_at) from postponements where task_id = …))`. Add the column-level `grant update` that the other owner fields have. Existing RLS covers it, since it is the same table.

#### 2. Task model and sync

**File**: `src/lib/tasks.ts`

**Intent**: Carry the new field on the device.

**Contract**: `stuckDecidedAt: string | null` on `Task`, `stuck_decided_at` in `TaskFields`, `TaskRow`, `taskEntity.columns`, `fromRow` and `fieldToKey`.

#### 3. Stuck rule

**File**: `src/lib/postponements.ts`

**Intent**: One pure rule shared by every screen.

**Contract**: `isStuck(task, postponements): boolean` returns true when the task is open, live and not waiting, `postponeStats(...).count >= CHRONIC_AT`, and either `stuckDecidedAt` is null or the newest postponement's `createdAt` is later than `stuckDecidedAt`. Also add `stuckTaskIds(tasks, postponements): Set<string>`, cached per list like `statsByTask`.

#### 4. Decision actions

**File**: `src/hooks/use-tasks.ts` (or the engine module that exposes `update`), plus `src/lib/stuck.ts`

**Intent**: The decisions as owner updates, each also stamping `stuck_decided_at`.

**Contract**:
- `handOff(task, name, followUp)` sets `waiting_for` and `follow_up_on`, with the default follow-up from `defaultFollowUp`.
- `bookSlot(task, day, time, minutes)` sets `start_date` and `start_time`, sets `duration_minutes` when given, and sets `due_date = day` when `due_date` is null or earlier than `day`.
- `keepAsIs(task)` sets only the stamp.
- Delete reuses `remove` and `restore` and needs no stamp.

The pure field-building lives in `src/lib/stuck.ts` (`bookSlotFields`, `handOffFields`) so it can be unit tested. A slot day before tomorrow is accepted only when it is today and the time hasn't passed.

#### 5. StuckDecisions component

**File**: `src/components/stuck-decisions.tsx`

**Intent**: The five choices in one place, with a `compact` variant (one line, "Stuck · decide", which expands in place) and a `card` variant.

**Contract**: `StuckDecisions({ task, variant, onDone? })`.
- The heading is "Postponed 3× · 6 days. What now?".
- Choices, in this order: Break down (disabled until Phase 4), Hand off, Book a slot, Delete, Keep as is.
- Hand off reuses `WaitingField` or its people suggestions with the 2/3/7 quick picks.
- Book a slot uses `DateFields` and `time-input` with tomorrow and next Monday as quick days and `DURATIONS` for the length.
- Errors show as `role="alert"` text, the same as other screens.

#### 6. Task screen

**File**: `src/app/task/[id].tsx`

**Intent**: Show the card above `PostponeHistory` when `isStuck`.

**Contract**: The card's saves go through the same update path, so the form must re-read the changed fields. Use the existing `version` bump (`onSorted` pattern) so the editor restarts from the saved task.

### Success Criteria:

#### Automated Verification:

- Migration applies cleanly: `npm run db:reset`
- pgTAP: an owner can set `stuck_decided_at` through sync and the AI cannot. A save that moves `due_date` and sets the stamp leaves `stuck_decided_at >=` the new postponement's `created_at`, both for an ordinary move and for a roll-over-day reschedule. RLS still holds: `npm run test:db`
- Unit tests for `isStuck`: counts 2 and 3; a decision before and after the newest postponement; waiting, completed and deleted tasks; a booking whose postponement is created after the local stamp, simulated by the server stamp. Unit tests for `bookSlotFields`: due earlier, later or null; slot today. Run with `npm test`
- `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- On `npm run web`: a task with 3 postponements shows the Stuck card. Keep as is hides it. Postponing the task again (Move to…) shows it again.
- Book a slot on Thu 10:00 for a task due today: start is Thu 10:00, due is Thu, the badge shows +1 and the card stays hidden. Thursday's day plan shows it as a fixed slot.
- Hand off to a named person with "3 days": the task appears on Waiting and the card is hidden.
- Delete, then Undo, restores the task and its subtasks.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 2: Prompt on Today and in the weekly review

### Overview

Put the compact prompt under stuck tasks on Today and in the day plan, and give the weekly review's Slipped step the full decisions.

### Changes Required:

#### 1. Today list and plan slots

**Files**: `src/app/(tabs)/index.tsx`, `src/components/plan-slot.tsx`

**Intent**: Render `StuckDecisions variant="compact"` right after `RolloverNote` for stuck tasks.

**Contract**: Compute `stuckTaskIds` once per render from `useTasks()` rather than calling it per row. A task shows at most one roll-over note and one stuck line.

#### 2. Weekly review Slipped step

**File**: `src/components/weekly-review-slipped.tsx`

**Intent**: For a stuck slipped task, show `StuckDecisions variant="card"` in place of the Move to… and Delete pair, keeping Open. Tasks that aren't stuck keep today's actions. A decided task leaves the list for this visit, as a moved task does now.

**Contract**: `onDone` adds the task to the `moved` set. Update the header comment, which currently says the decisions are S-21's.

### Success Criteria:

#### Automated Verification:

- Existing weekly review and Today tests still pass, with a new test that a stuck task in `slippedTasks` is still listed (the selector is unchanged): `npm test`
- `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- On Today and in the approved plan, a stuck task shows "Stuck · decide" under its roll-over note. Expanding it and choosing Keep as is removes the line without reloading.
- In the weekly review, the Slipped step shows the decisions for a stuck task, and choosing one removes it from the list.
- Offline (devtools offline): Keep as is and Book a slot work and sync on reconnect, and the prompt stays hidden after the sync.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 3: AI breakdown on the server

### Overview

A read-only function that proposes steps, and an RPC that saves the edited steps as subtasks together with their AI log.

### Changes Required:

#### 1. Proposal function

**Files**: `supabase/functions/task-breakdown/index.ts`, `supabase/functions/task-breakdown/breakdown.ts`, `breakdown_test.ts`; shared prompt code in `supabase/functions/_shared/claude.ts` or a new `_shared/breakdown.ts`

**Intent**: Given a task id, read the task server-side (title, raw input, checklist, existing subtask titles, list name, due date) and ask Claude for 2–7 concrete next steps in the task's language. Never write anything.

**Contract**:
- Request: `POST { taskId }` with the owner's JWT.
- Response: `{ model, steps: { title: string }[] }`.
- Errors: `400` for a bad body, `404` for a task that isn't the owner's, `503` for a provider failure.
- The system prompt treats task text as data and asks for short, actionable step titles (no numbering, no dates), never translating and never repeating existing subtasks. Use structured output with zod. Set `verify_jwt: false` in `supabase/config.jsonc` and check the owner with `ownerOf`. The key is `ANTHROPIC_API_KEY`, already set. Timeout around 15 s.

#### 2. Save RPC

**File**: `supabase/migrations/20270110100000_task_breakdown.sql`

**Intent**: Insert the saved steps and their log in one transaction.

**Contract**: `public.save_breakdown(p_task uuid, p_steps jsonb, p_model text) returns uuid` (the batch id). It is `security definer` and checks that `auth.uid()` owns `p_task`, which must be live and open.
- The steps' parent is `p_task`, or `p_task`'s parent when `p_task` is a subtask. Their list is the parent's list.
- Each step is `{ title, due_date? }`. Titles are trimmed, 1–500 characters, with at most 10 steps.
- Each step is inserted with `field_source = 'ai'` for its fields and an `ai_changes` row (`field = 'created'`, kind `applied`, `model = p_model`, the shared `batch_id`).
- When `p_model` is null (the owner wrote the steps after an AI failure), insert with `field_source = 'owner'` and no log rows.
- Grant execute to `authenticated` only, and add a pgTAP file.

#### 3. Device client

**File**: `src/lib/ai-api.ts`

**Intent**: `fetchBreakdown(taskId)` returns the proposal or null, and `saveBreakdown(taskId, steps, model)` returns the batch id or throws.

**Contract**: The same timeout and null-on-failure style as `fetchPreview`. The save uses `supabase.rpc`, followed by the sync engine's pull so the new tasks show (use the existing "pull now" entry point).

### Success Criteria:

#### Automated Verification:

- `npm run test:functions`: the prompt is built from a task (existing subtasks are listed and the text is fenced as data); replies with 0, 1, 7 or 12 steps are clamped or rejected; a refusal gives empty steps; another owner's task gives 404.
- `npm run test:db`: `save_breakdown` rejects another owner's task and deleted or completed tasks; a subtask's steps become siblings; one `created` row per step shares a batch; `p_model = null` writes owner tasks and no log; there are at most 10 steps.
- `npm run typecheck`, `npx expo lint`

#### Manual Verification:

- With the local stack, calling the function for a Polish task title returns Polish steps.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Phase 4: Breakdown editor

### Overview

The owner-facing breakdown: open it from any task or from the Stuck card, edit the proposal, save, and Undo.

### Changes Required:

#### 1. Proposal model

**File**: `src/lib/breakdown.ts`

**Intent**: Pure editing of a proposal: rename, remove, add and move steps, and set the first step's date.

**Contract**: `Proposal = { model: string | null; steps: { key: string; title: string; dueDate: string | null }[] }`. `fromAi(steps, parentDue)` dates only the first step, using the parent's due date. `toSave(proposal)` drops blank titles. If the owner edits nothing, the model stays as the AI's; a proposal started empty after a failure has `model = null`.

#### 2. Editor component

**File**: `src/components/task-breakdown.tsx`

**Intent**: A sheet or section that loads the proposal ("Asking the AI…") and shows editable rows. It has Save and Cancel. A failure shows the message and leaves an empty editor.

**Contract**:
- Save calls `saveBreakdown`. On success it stamps `stuck_decided_at` when opened from the Stuck card, closes, and shows `showUndo("Added 3 steps", …)`.
- Undo deletes the batch's steps that `untouchedByOwner` still allows, using the AI change undo path for `created` rows.
- On a save failure the editor stays open with its text and shows "Couldn't save. Check the connection and try again."
- Offline, the button reads "Break down needs a connection".

#### 3. Entry points

**Files**: `src/app/task/[id].tsx`, `src/components/stuck-decisions.tsx`

**Intent**: A "Break down with AI" link near Subtasks on every open task (subtasks included, where the steps are added as siblings), and the enabled Break down choice in `StuckDecisions`, which opens the same editor. On Today and in the weekly review it navigates to the task screen with `?breakdown=1`.

**Contract**: The task screen opens the editor when `breakdown=1` is in its params.

### Success Criteria:

#### Automated Verification:

- Unit tests for `breakdown.ts`: first-step dating, a blank-title drop, a parent with no due date, and model null after a failure: `npm test`
- `npm run typecheck`, `npx expo lint`, `npm run build:web`

#### Manual Verification:

- From a stuck task's card: Break down, rename one step, remove one, Save. The steps appear under Subtasks, the first one is due today and on Today, the prompt is gone, and AI activity lists the steps as created.
- Undo straight after saving removes all the steps. Completing one step and then undoing from AI activity keeps that step.
- Break down on a subtask adds the steps as siblings under its parent.
- With the provider key unset locally, the editor opens empty with the message; writing two steps and saving creates owner tasks with no AI activity entry.
- On the iPhone Home Screen app, the editor is usable with the keyboard up.

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase.

---

## Testing Strategy

### Unit Tests:

- `isStuck` and `stuckTaskIds`: the threshold, the decision stamp against the newest postponement, and the exclusions (waiting, completed, deleted).
- `bookSlotFields` and `handOffFields`: due date moves only forward; the follow-up default.
- `breakdown.ts` proposal editing.

### Integration Tests:

- pgTAP: the stamp logic in `apply_task_change` for an ordinary move and for a roll-over-day reschedule; `save_breakdown` ownership, sibling placement, logging and the owner-written path; RLS checks for the new column through `npm run test:db`.
- Deno: the prompt, clamping and error mapping of `task-breakdown`.

### Manual Testing Steps:

1. Seed a task and postpone it 3 times with Move to…. Check the prompt on Today, in the plan, on the task screen and in the weekly review.
2. Try each decision once, and check that the prompt returns after one more postponement (except after Delete).
3. Book a slot on the day of a roll-over and check the count and that the prompt stays hidden.
4. Run the breakdown with the AI available and unavailable, then undo.

## Performance Considerations

`stuckTaskIds` is computed once per postponement list and cached like `statsByTask`, so rows stay cheap. The breakdown is one function call per tap and is never automatic, which keeps it well inside the Free plan's invocation budget.

## Migration Notes

The migration is additive (a nullable column and a new function), so existing tasks start undecided. Chronic tasks that already exist will show the prompt once after deploy, which is intended.

## References

- Roadmap: `context/foundation/roadmap.md` § S-21
- Postponements: `context/archive/2026-12-19-overdue-replan-and-postpones/plan.md`, `src/lib/postponements.ts`
- AI-created tasks pattern: `supabase/migrations/20261229100000_meeting_notes.sql`, `src/lib/ai-changes.ts`
- Slipped step: `src/components/weekly-review-slipped.tsx`, `context/changes/weekly-review/plan.md`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Stuck rule and decisions on the task screen

#### Automated

- [x] 1.1 Migration applies cleanly: `npm run db:reset` — ca8f4a6
- [x] 1.2 pgTAP: decision stamp, AI refusal, stamp past new postponement (move and roll-over reschedule), RLS — ca8f4a6
- [x] 1.3 Unit tests for `isStuck` and `bookSlotFields`: `npm test` — ca8f4a6
- [x] 1.4 `npm run typecheck`, `npx expo lint` — ca8f4a6

#### Manual

- [x] 1.5 Stuck card shows at 3 postponements; Keep as is hides it; another postponement brings it back — ca8f4a6
- [x] 1.6 Book a slot moves start and due, counts +1, card stays hidden, fixed slot in Thursday's plan — ca8f4a6
- [x] 1.7 Hand off makes it waiting-for and hides the card — ca8f4a6
- [x] 1.8 Delete and Undo restore the task and subtasks — ca8f4a6

### Phase 2: Prompt on Today and in the weekly review

#### Automated

- [x] 2.1 Today and weekly review tests pass, with the stuck slipped-task test: `npm test` — a1e57e8
- [x] 2.2 `npm run typecheck`, `npx expo lint` — a1e57e8

#### Manual

- [x] 2.3 "Stuck · decide" under stuck tasks on Today and in the plan; Keep as is removes it — a1e57e8
- [x] 2.4 Slipped step offers the decisions; a decided task leaves the list — a1e57e8
- [x] 2.5 Decisions work offline and stay hidden after sync — a1e57e8

### Phase 3: AI breakdown on the server

#### Automated

- [x] 3.1 `npm run test:functions` for `task-breakdown` — 42406ca
- [x] 3.2 `npm run test:db` for `save_breakdown` — 42406ca
- [x] 3.3 `npm run typecheck`, `npx expo lint` — 42406ca

#### Manual

- [x] 3.4 A Polish task returns Polish steps on the local stack — 42406ca

### Phase 4: Breakdown editor

#### Automated

- [x] 4.1 Unit tests for `breakdown.ts`: `npm test` — 35fda48
- [x] 4.2 `npm run typecheck`, `npx expo lint`, `npm run build:web` — 35fda48

#### Manual

- [x] 4.3 Break down from the Stuck card: steps saved, first due today, prompt gone, AI activity lists them — 35fda48
- [x] 4.4 Undo removes untouched steps; a completed step is kept — 35fda48
- [x] 4.5 Break down on a subtask adds siblings — 35fda48
- [x] 4.6 AI unavailable: empty editor, owner-written steps save without an AI log — 35fda48
- [x] 4.7 Editor usable on the iPhone Home Screen app with the keyboard up — 35fda48
