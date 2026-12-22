<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Stuck-Task Decisions

- **Plan**: context/changes/stuck-task-decisions/plan.md
- **Scope**: All phases (4 of 4)
- **Date**: 2026-12-22
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 5 warnings, 5 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Notes: all planned changes and tests are present; the documented adaptations match the code. Benign drifts: saving a breakdown stamps any stuck task (not only from the Stuck card); Book a slot uses day chips + typed phrase instead of DateFields. Automated criteria re-run 2026-12-22: typecheck, lint, 707 unit, 725 pgTAP, 165 Deno, build:web — all pass.

## Findings

### F1 — A stuck decision on the task screen discards unsaved form edits

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/app/task/[id].tsx:367-371, src/components/stuck-decisions.tsx:69-82
- **Detail**: Every decision except Delete calls onDone → onSorted(), which bumps the editor key and remounts TaskEditor; unsaved edits in the form are dropped silently. "Sort with AI" guards the same remount with "Save or undo your changes first, then sort."
- **Fix A ⭐ Recommended**: Before a decision, run the form's collect(); if there are pending edits, refuse with "Save or undo your changes first, then decide."
  - Strength: Same guard as sortNow (task/[id].tsx:324-329); no data loss, small change.
  - Tradeoff: One extra step for the owner when they edited first.
  - Confidence: HIGH — existing pattern on the same screen.
  - Blind spot: None significant.
- **Fix B**: Don't remount; update only the decided fields' drafts in the form.
  - Strength: No interruption.
  - Tradeoff: Must sync several draft states (due, start, waiting) by hand; easy to get wrong.
  - Confidence: MED — more moving parts.
  - Blind spot: Interplay with the form's "initial" snapshot.
- **Decision**: FIXED (Fix A) — StuckDecisions `guard`; task screen refuses a decision over unsaved edits

### F2 — ?breakdown=1 reopens the editor (and calls Claude again) after any remount

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/task/[id].tsx:127-128
- **Detail**: breakingDown starts from openBreakdown and the route param stays set; a decision or Sort with AI remounts the editor and the breakdown opens again with a fresh fetchBreakdown.
- **Fix**: Clear the param once used (router.setParams({ breakdown: undefined })).
- **Decision**: FIXED — the flag is read once into screen state and cleared from the address; a reload of the form no longer reopens the breakdown

### F3 — Retry after a successful save can create the steps twice

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/task-breakdown.tsx:61-63
- **Detail**: If saveBreakdown succeeds but the local stuck stamp (update) throws, the catch shows "Couldn't save… try again" and keeps the editor open; tapping Save again calls save_breakdown a second time (no idempotency).
- **Fix**: Close and show the Undo toast as soon as the RPC succeeds; handle a stamp failure separately (it only affects the prompt).
- **Decision**: FIXED — the editor closes and offers Undo as soon as save_breakdown succeeds; a failed stuck-decision write only adds a note to the toast

### F4 — Undo silently does nothing when the sync fails

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/task-breakdown.tsx:73-79
- **Detail**: undo() awaits sync(), which never rejects; offline or failing, the 'created' rows are not on the device, undoAi([]) does nothing and no message appears.
- **Fix**: When no matching change ids are found (or fewer than the saved steps), show "Couldn't undo yet — try again from AI activity when online."
- **Decision**: FIXED — Undo counts steps not on the device yet and says so ("try again from AI activity when online"), with Try again when none could be removed; owner-written steps are checked the same way

### F5 — Break down from the Stuck card ignores being offline

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/stuck-decisions.tsx:144-148
- **Detail**: Only the task-screen link shows "Break down needs a connection"; the card's Break down (and ?breakdown=1) opens the editor offline, which then says "Couldn't get a proposal" and fails to save.
- **Fix**: Apply the same syncState === 'offline' check in StuckDecisions (disabled, "Break down needs a connection").
- **Decision**: FIXED — Break down on the stuck card is greyed out offline ("Break down needs a connection"); ?breakdown=1 does not open the editor offline

### F6 — Claude's SDK retry outlives the device's wait

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/task-breakdown/breakdown.ts:109, supabase/functions/_shared/claude.ts:28
- **Detail**: createClaude sets maxRetries: 1 and the request timeout is 15 s, so a retry can run to ~30 s while the device gives up at 20 s; the retry is wasted (harmless, well within 150 s).
- **Fix**: Pass maxRetries: 0 in the request options of propose().
- **Decision**: FIXED — maxRetries: 0 on the breakdown request (pinned in breakdown_test.ts)

### F7 — A subtask whose parent is deleted gets second-level subtasks

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Architecture
- **Location**: supabase/migrations/20270110100000_task_breakdown.sql:55-59
- **Detail**: When the parent is deleted, v_parent falls back to the subtask itself, so steps nest two levels deep — against the one-level model. (The device already shows such a subtask as top-level.)
- **Fix**: Fall back to top level (parent_id null) instead of the subtask, matching how the device treats a subtask with a deleted parent.
- **Decision**: FIXED — steps of a subtask whose parent is gone are saved top-level in its list (migration edited in place, not deployed; new pgTAP check)

### F8 — Saved steps stamped 'ai' can be re-listed by the AI sort

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270110100000_task_breakdown.sql:85-87
- **Detail**: Every field of a saved step is stamped 'ai' (by design, so one Undo removes the batch), including list_id inherited from the owner's parent. With ai_sorted_at null, the AI sort may later move a step's list away from its parent's.
- **Fix**: Insert steps with ai_sorted_at = now() so the sort skips them (they already carry the parent's list).
  - Strength: Steps stay with their parent; same mechanism repeat copies use (apply_task_change sets ai_sorted_at for copies).
  - Tradeoff: Steps get no AI tags/priority; they rarely need them.
  - Confidence: HIGH — mirrors an existing rule.
  - Blind spot: Haven't confirmed which sweep selects by ai_sorted_at null for server-inserted rows.
- **Decision**: FIXED — steps are inserted with ai_sorted_at = now() (confirmed the ai-sort sweep selects ai_sorted_at null); new pgTAP check

### F9 — AI activity heads a breakdown "Created from a meeting" once a step is gone

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Pattern Consistency
- **Location**: src/app/ai-activity.tsx:69-74
- **Detail**: The "Steps for …" heading needs the step on the device; after it is deleted or pruned, the group falls back to "Created from a meeting".
- **Fix**: Fall back to "Created by AI" when no meeting note matches the batch, instead of assuming a meeting.
- **Decision**: FIXED — "Created by AI" when no meeting note matches the batch (also covers a meeting whose note is no longer on the device)

### F10 — Cross-device edge: a later stamp skips the move past the booking

- **Severity**: 🔍 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/migrations/20270110090000_stuck_decisions.sql:284-305
- **Detail**: If another device already stored a later stuck_decided_at, this push drops the field from v_apply and the stamp isn't moved past a booking's postponement in the same push; the prompt can reappear once. Rare; effect is only a prompt.
- **Fix**: Run the stamp-move whenever the change carried stuck_decided_at (v_fields, not v_apply).
- **Decision**: FIXED — the stamp move runs whenever the change includes stuck_decided_at (v_fields), with a pgTAP check for a decision that lost to a later one
