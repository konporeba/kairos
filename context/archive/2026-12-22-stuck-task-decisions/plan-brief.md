# Stuck-Task Decisions — Plan Brief

> Full plan: `context/changes/stuck-task-decisions/plan.md`

## What & Why

Roadmap S-21 (FR-029, FR-009). A task postponed again and again isn't a scheduling problem; it needs a decision. When a task reaches its 3rd postponement, Kairos asks the owner to choose: **break it down** (the AI proposes subtasks the owner edits before saving), **hand it off**, **book a slot**, **delete it**, or **keep it as is**. The AI breakdown is also available on request for any task. This also completes the weekly review's Slipped step, which so far offers only Move to…, Delete and Open.

## Starting Point

S-06 already counts postponements and marks a task "chronic" at 3 (`CHRONIC_AT`). The count only goes up, and nothing records that the owner dealt with a task. Subtasks are one level deep. Waiting-for (S-11), start-time slots in the day plan (S-05) and the meeting-notes pattern for AI-created tasks (S-12) already exist and are reused.

## Desired End State

Stuck tasks show a prompt under their row on Today and in the plan, as a card on the task screen, and in the weekly review. Each decision hides the prompt until the next postponement. "Break down with AI" works on any open task. The saved steps are logged as one AI batch, and a single Undo removes them.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| Threshold | At the 3rd postponement | Same rule as the chronic badge, so the two never disagree. |
| Re-prompt | Only after another postponement following the decision | A decision that didn't work gets reviewed; one that worked stays quiet. |
| Book a slot | Sets start day and time; moves due to that day if earlier; counts as a postponement | Honest counts, and the nightly roll-over won't undo the booking. |
| Placement | Today and plan rows, task screen, weekly review | Covers the moment of slip, the detail view and the review the PRD names. |
| Way out | "Keep as is" records a decision | An honest exit without daily nagging. |
| Breakdown dates | Parent unchanged; first step due on the parent's due date | Today shows a small first step instead of the big task. |
| Stuck subtask | Steps become siblings under its parent | Keeps the one-level subtask model. |
| AI log | Steps logged as AI-created in one batch; Undo removes the untouched ones | Follows the meeting-notes pattern and keeps every AI change undoable. |
| Decision record | One owner field, `stuck_decided_at`, stamped by the server past any postponement the same save creates | Works offline, and a booking doesn't re-trigger the prompt. |

## Scope

**In scope:** the stuck rule, the five decisions, prompts in three places, the AI breakdown on any task (proposal, editor, save, Undo), and manual steps when the AI fails.

**Out of scope:** nested subtasks, snooze, push for stuck tasks, automatic breakdowns, messaging the person a task is handed off to, and any change to how postponements are counted.

## Architecture / Approach

One pure rule, `isStuck`, runs over the postponements on the device. Decisions are ordinary owner field updates through sync, so they work offline. One shared `StuckDecisions` component appears everywhere. The breakdown uses a read-only edge function (`task-breakdown`, Claude Haiku) for the proposal. Saving goes through a server RPC (`save_breakdown`) that writes the steps and their `ai_changes` rows together, because only the server writes that log. Saving needs a connection, and the editor keeps its text if a save fails.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Stuck rule and decisions | Field, rule, and four decisions on the task screen | The stamp must cover the postponement the booking itself creates |
| 2. Today and weekly review | Compact prompt on Today and in the plan; decisions in Slipped | Keeping three placements consistent (one component) |
| 3. Breakdown server | Proposal function and save RPC with AI log | Prompt quality and step count in the owner's language |
| 4. Breakdown editor | Edit, save and Undo; fallback when the AI fails | Keyboard and sheet usability on the iPhone web app |

**Prerequisites:** S-06 (done), S-11 (done), S-27 (merged). `ANTHROPIC_API_KEY` is already a function secret.
**Estimated effort:** about 3–4 sessions across 4 phases.

## Open Risks & Assumptions

- Existing chronic tasks will all prompt once after deploy. This is intended, but the first day may look busy.
- The stamp relies on the postponement trigger running inside `apply_task_change`'s update statement, before the stamp. pgTAP covers both the ordinary move and the roll-over-day paths.
- Saved steps count as AI-created even when the owner edited the proposal, so editing a step after saving makes it the owner's and protects it from Undo.

## Success Criteria (Summary)

- No task reaches a 3rd postponement without the owner being asked once to decide, and no task is asked about again until it slips again.
- A breakdown turns a stuck task into a dated first step on Today in a few taps, and one Undo removes it all.
