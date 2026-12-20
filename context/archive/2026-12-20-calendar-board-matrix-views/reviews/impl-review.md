<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Calendar, Board and Matrix Views (S-08)

- **Plan**: context/changes/calendar-board-matrix-views/plan.md
- **Scope**: All 5 phases
- **Date**: 2026-12-20
- **Verdict**: REJECTED (one critical bug, confined to drag; small fix)
- **Findings**: 1 critical, 3 warnings, 6 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | WARNING |
| Safety & Quality | FAIL |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | WARNING |

Automated checks re-run 2026-12-20: npm test 319 passed; test:db 19 files PASS; typecheck 0; lint 0; build:web OK. Success Criteria is WARNING because manual check 4.5 (drag moves a card) is ticked, but F1 shows the drop target is lost after the first hover change.

## Findings

### F1 — Drag drop targets are wiped on the first hover change

- **Severity**: ❌ CRITICAL
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/components/draggable-card.tsx:42-76, 85-86
- **Detail**: The context value is memoised on `[enabled, hovered]`, so `register` is a new function after every hover change. `useDropTarget`'s effect depends on `register`; its cleanup deletes the target's measured rect, and rects are measured only at drag start. After the first hover (usually the card's own column), every rect is gone: the highlight clears and the drop finds no target, so nothing moves. It also re-renders every card and target on each hover change. Reproduced by the reviewer with the same pattern in React 19 + jsdom; contradicts manual check 4.5, so drag must be re-tested.
- **Fix**: Keep the drag actions stable (memo with no `hovered`; `enabled` and `onDrop` read from refs), put `hovered` in its own context read only by targets, and don't delete rects in the register cleanup (start() clears them). Re-test drag on web.
  - Strength: Removes the bug at its source and stops re-rendering all cards per hover change.
  - Tradeoff: A second small context in draggable-card.tsx.
  - Confidence: HIGH — the effect/cleanup sequence is visible in the code.
  - Blind spot: Behaviour of RNGH 3 when the dragged card re-renders mid-gesture (it already re-renders per pan update and worked in the manual check up to the drop).
- **Decision**: FIXED — drag actions memoised on `enabled` only; hovered moved to its own context read by targets; register cleanup no longer deletes measured rects. No component test library in the repo, so verified by owner re-test of drag.

### F2 — Undo after completing a Doing task puts it in To do

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/hooks/use-complete-task.ts:26 (with src/lib/sync-engine.ts:574-577)
- **Detail**: The toast's Undo calls `complete(id, false)`, which now also writes `board_status: 'todo'`. Completing a Doing card with open subtasks and tapping Undo moves it to To do instead of restoring it.
- **Fix**: Undo restores the status the task had: `update(task.id, { completed_at: null, board_status: task.boardStatus })`.
- **Decision**: FIXED — Undo writes `{ completed_at: null, board_status: task.boardStatus }`.

### F3 — A capture on the Calendar goes into the hidden list filter

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Scope Discipline
- **Location**: src/app/(tabs)/views.tsx:63-67
- **Detail**: The list filter is hidden on the Calendar, but `TaskScreen listId` still uses it, so a quick add there is silently filed in the list last chosen on Board/Matrix.
- **Fix**: Pass the filter's list to the capture bar only on Board and Matrix (null on Calendar).
- **Decision**: FIXED — the capture bar gets the filtered list only on Board and Matrix.

### F4 — Undoing an AI completion would leave the task in Doing

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Plan Adherence
- **Location**: src/lib/sync-engine.ts:677 (undoAi)
- **Detail**: The plan says reopening anywhere writes `todo`. `undoAi` restores before-values field by field, so undoing an AI-set `completed_at` would clear it without `board_status: 'todo'`. Theoretical today: nothing lets the AI complete tasks yet (no AI code writes completed_at); it becomes real with the FR-008 agent tools.
- **Fix A ⭐ Recommended**: Accept and note it for the slice that lets agents complete tasks (FR-008).
  - Strength: No code for a path that cannot happen yet.
  - Tradeoff: A known gap to remember.
  - Confidence: HIGH — grep shows no AI writer of completed_at.
  - Blind spot: None significant.
- **Fix B**: In `undoAi`, add `board_status: 'todo'` (as an owner change) when the restored completed_at is null.
  - Strength: Closes the gap now.
  - Tradeoff: Touches the AI undo path, untested for this case.
  - Confidence: MEDIUM.
  - Blind spot: How undo batches interact with the added field.
- **Decision**: ACCEPTED (Fix A) — noted in change.md "Open follow-up" for the FR-008 agent-tools slice.

### F5 — Board pager: tapping a column chip flickers through the middle page

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/board-view.tsx:160-182
- **Detail**: The animated scroll fires `onScroll`, which sets intermediate pages, so To do → Done briefly selects Doing. After a width change the offset is not re-synced.
- **Fix**: Ignore `onScroll` while a chip-started scroll is under way (remember the target page until it is reached).
- **Decision**: FIXED — a tab tap remembers its target page and scroll events do not change the tab until it is reached; the pager re-aligns to the chosen page after a width change.

### F6 — Calendar stays on yesterday after midnight

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/calendar-view.tsx:101
- **Detail**: `anchor` is set to today only on mount; left open overnight, the calendar keeps yesterday (now a past day, without the plan) until Today is tapped.
- **Fix**: Store "following today" (anchor = null) and derive the anchor from `today` until the owner navigates.
- **Decision**: FIXED — the calendar follows today (anchor null) until ‹ or › is pressed; Today returns to following.

### F7 — taskEntity.normalise does not normalise boardStatus

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/tasks.ts:272-292
- **Detail**: The plan's Key Discoveries list `normalise`. A task cached before the change has `boardStatus` undefined; harmless today because every reader checks `=== 'doing'`.
- **Fix**: Normalise anything other than 'doing' to 'todo'.
- **Decision**: FIXED — normalise maps anything but "doing" to "todo"; unit test added.

### F8 — Mouse drag lifts on movement in any direction

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/draggable-card.tsx:112
- **Detail**: The plan said drag activates on horizontal movement or long press; with a mouse it activates on any 6 px move (touch uses the long press). The intent — columns still scroll — holds, since mouse scrolling uses the wheel/trackpad; manual check 4.6 passed.
- **Fix**: Accept and note as a deviation in change.md.
- **Decision**: ACCEPTED — recorded under "Deviations from the plan" in change.md.

### F9 — Unplanned extras (benign)

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Scope Discipline
- **Location**: views.ts:23, board-view.tsx:166, calendar-view.tsx:107, matrix-view.tsx:49
- **Detail**: Inbox option in the filter, orphaned subtasks shown as cards, column picker above the phone pages, week view starting Monday, "Not synced" mark on cards.
- **Fix**: Accept and record them as deviations in change.md.
- **Decision**: ACCEPTED — recorded under "Deviations from the plan" in change.md.

### F10 — Day plan computed twice; drag rects stale if the page scrolls mid-drag

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/calendar-view.tsx:110; src/components/draggable-card.tsx:56-62
- **Detail**: CalendarView runs buildDayPlan alongside the mounted Today tab (cheap for one user). Drop rects are measured once at lift, so wheel-scrolling the page during a drag would misplace them.
- **Fix**: Accept both (single owner; rare interaction).
- **Decision**: ACCEPTED — single owner; rare interaction.

## Triage summary (2026-12-20)

- Fixed: F1, F2, F3, F5, F6, F7
- Accepted: F4 (Fix A, open follow-up in change.md), F8, F9 (deviations in change.md), F10
