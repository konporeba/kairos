# Duplicate Merge Suggestions — Plan Brief

> Full plan: `context/changes/duplicate-merge-suggestions/plan.md`

## What & Why

Roadmap S-16 (FR-006): the same item often reaches Kairos twice, for example a call you quick-added on Monday and the same call in Tuesday's meeting notes, or a screenshot taken twice. The AI suggests merging such pairs; nothing merges until you tap Merge, so no information is ever lost silently.

## Starting Point

Every capture already passes through AI sort within about 10 seconds; suggestions are synced `ai_changes` rows shown as chips (like the meeting import's "keep?"); confidence bars learn from your taps. There is no text-similarity search and no way to merge tasks yet.

## Desired End State

A new task that is very likely the same as an open one shows "Same as '…'? · 86% sure · Merge · Not the same". Merge folds it into the older task in one step, which keeps everything it had and gains the new one's notes, files, steps, logged time and source ("Also from: Weekly sync"). One Undo, from the toast or AI activity, puts both back while it is still safe.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) |
| --- | --- | --- |
| What is checked | Every new top-level task, any source | Accidental double captures matter as much as cross-source ones. |
| Compared with | Open top-level tasks; never a repeat copy or its chain | A completed task is history; "Pay rent" copies are not duplicates. |
| When it suggests | One best match, high confidence (~80%), dismissed pairs never again | Few, useful prompts; "Q1 report" vs "Q2 report" stays quiet. |
| Which task stays | The one captured first | Nothing you set changes; history stays whole. |
| Fields | Fill only the older task's empty fields | No information lost, nothing you set overwritten. |
| What moves | Notes (appended, with a version), attachments, subtasks, checklist, logged time, source | Nothing the new capture carried is lost. |
| Undo | One Undo from toast or AI activity, refused if you edited what moved | Matches other AI changes and the "nothing lost" rule. |
| Where shown | Chip on the new task, row marker, AI activity | Same places as every other suggestion. |
| Offline | Merge needs a connection | One atomic server step; Undo stays reliable. |
| Learning | Your taps move the merge bar, like list/tag corrections | Fewer wrong prompts over time (FR-007). |
| Existing tasks | Not scanned now | Small scope; imported tasks get checked as new captures. |

## Scope

**In scope:** detection inside AI sort (trigram shortlist + Claude Haiku), the suggestion and its learning, server merge and undo with a merge record, chip, toast, AI activity, "Also from" line, production.

**Out of scope:** scanning existing tasks, subtasks or completed tasks as candidates, automatic merges, a pick-the-fields sheet, offline merges, moving postponements/research/chat/shares/reminders.

## Architecture / Approach

AI sort runs a third parallel step for a first sort of a top-level, non-repeat task: the database returns up to 5 similar open tasks (`pg_trgm`); only then Claude Haiku names at most one match with a confidence, and `suggest_merge` logs a suggestion. A failure never fails the sort. `merge_tasks` (owner, online) merges in one transaction and records what moved in `task_merges`; `undo_merge` reverses that record or refuses.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Spotting duplicates | Suggestions on new captures, learning bar | Wrong matches; tuned by prompt and the 80% bar |
| 2. Merge and Undo on the server | One-transaction merge and exact undo | Losing data in a move; covered by pgTAP |
| 3. Screens | Chip, toast, AI activity, "Also from" | Stale suggestions after edits on another device |
| 4. Production | Live, checked with real captures | Redeploying every function that bundles AI sort |

**Prerequisites:** S-12 and S-14 done (both archived).
**Estimated effort:** ~3–4 sessions across 4 phases.

## Open Risks & Assumptions

- Claude Haiku's judgement of "same item" decides usefulness; the 80% bar and learning are the safety valve.
- Trigram similarity on titles misses duplicates worded completely differently ("ring Anna" vs "call Anna"); accepted for now.
- `unaccent` may need an immutable wrapper for the index.

## Success Criteria (Summary)

- Real duplicates from meetings and screenshots get one clear suggestion; near-misses stay quiet.
- A merge never loses anything, and Undo puts both tasks back.
