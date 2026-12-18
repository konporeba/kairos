<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: AI Day Plan (S-05)

- **Plan**: context/changes/ai-day-plan/plan.md
- **Scope**: All 4 phases (commits f0014b0, c439501, 37ee378, 057a760)
- **Date**: 2026-12-18
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 6 warnings, 4 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | WARNING |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

Automated: jest 231 passed, typecheck and lint clean, test:functions 33 passed, test:db 205 passed (14 files), build:web OK. Manual: 1.4, 2.3, 2.4, 3.3, 3.4, 4.3, 4.4 pending (need production).

Checked and fine: RLS and owner isolation on meetings/day_plans/owner_settings, `security invoker` + empty search_path on the new sync functions, apply_changes keeps all earlier branches, read-calendar checks the owner first and never logs the image, nothing from "What We're NOT Doing" was built.

Note for the owner (follows the plan, not a defect): after approval, approved tasks are placed before new ones, so a new Q1 task can land in "Doesn't fit today" while an approved Q4 task keeps its slot until you approve again.

## Findings

### F1 — A refused screenshot wipes the day's screenshot meetings

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/read-calendar/read.ts:114-116, src/components/calendar-import.tsx:58-62
- **Detail**: On a refusal or unparsed reply the function returns 200 `{meetings: [], note}`; the device treats it as a reading and removes all earlier screenshot meetings for today. The plan says a failure leaves the plan unaffected.
- **Fix**: Return 503 on refusal/unreadable reply, and on the device never remove existing screenshot meetings when a reading has zero meetings (show the message instead).
- **Decision**: FIXED

### F2 — Fixing a screenshot meeting by hand is lost on the next read

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/components/meeting-editor.tsx:42-47, src/lib/calendar-import.ts:15
- **Detail**: Editing keeps `source: 'screenshot'`, so a re-read replaces the corrected meeting. The plan's manual test is "fix one misread time by hand".
- **Fix**: When the owner edits a screenshot meeting, also set `source: 'owner'` so later readings keep it.
- **Decision**: FIXED

### F3 — Pins drop silently: at their start minute, or when outside the work day

- **Severity**: ⚠️ WARNING
- **Impact**: 🔎 MEDIUM — real tradeoff; pause to reason through it
- **Dimension**: Safety & Quality
- **Location**: src/lib/day-plan.ts:201-210, src/components/plan-slot.tsx (savePin)
- **Detail**: A 10:00 pin is ignored from 10:01 (work window starts at now), so the task being worked on jumps behind others and loses "Pinned". A pin at 18:00 with a 17:00 day end is saved but has no effect and no message.
- **Fix**: Keep a pin while its slot is still running (ignore it only once it has ended), and in the pin field refuse times outside the work day with a message.
  - Strength: Matches what "pin" means to the owner; small, testable change in the planner and one check in the UI.
  - Tradeoff: A running pinned task can overlap a meeting added later (shown as a clash, as for fixed tasks).
  - Confidence: HIGH — the same "fixed block" path already handles overlaps.
  - Blind spot: None significant.
- **Decision**: FIXED

### F4 — "Fill" tasks show Move / Pin controls that do nothing, and fill runs while Today tasks overflow

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/day-plan.ts:260-302, src/components/plan-slot.tsx
- **Detail**: Fillers are always placed in the last step, outside pins and approved order, so moving or pinning one has no visible effect (but stamps approval). The plan also says fill happens only when free time remains after all of Today's tasks; now a filler can take best hours while Today tasks sit in "Doesn't fit today".
- **Fix**: Skip the fill when anything overflows, and hide Move/Pin for fill slots (`canMove` false; no ⋯ menu).
- **Decision**: FIXED

### F5 — Calendar import can stay stuck "busy" and works from a stale meeting list

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/components/calendar-import.tsx:57-65
- **Detail**: No try/finally around the meeting writes; a thrown error leaves the buttons disabled. The list of meetings to replace is captured before the up-to-60-second read, so screenshot meetings synced in meanwhile survive as duplicates.
- **Fix**: Wrap in try/finally and read the current meetings after the reading returns (from the engine state via a ref).
- **Decision**: FIXED

### F6 — Done tasks are listed under "Done today", not greyed in their slot; plan text out of date

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: src/lib/day-plan.ts:154, src/app/(tabs)/index.tsx:163-170; plan.md:52, :91
- **Detail**: The plan's slot contract has `done` and asks for done tasks in their slot; `day_plans` stores no slot times, so "keep the slot it had" can't work. Also plan.md still says "Today" uses `owner_settings.time_zone` and that the database checks start < end; both were changed (recorded only in change.md).
- **Fix**: Record these as deviations in plan.md (done tasks listed separately; device clock; validation on the device), rather than building done-in-slot.
- **Decision**: FIXED

### F7 — Today keeps yesterday's date for up to a minute after the app wakes

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/hooks/use-now.ts
- **Detail**: No refresh on resume; tapping Approve right after opening in the morning could write yesterday's plan.
- **Fix**: Refresh the time when the app becomes active (AppState / visibility), as `use-job-health.ts` does.
- **Decision**: FIXED

### F8 — After work hours every open task shows as "Doesn't fit today"

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/lib/day-plan.ts:148, src/app/(tabs)/index.tsx
- **Detail**: Reads like an overload warning in the evening.
- **Fix**: When the work day is over, title the section "Left for tomorrow" with a matching line.
- **Decision**: FIXED

### F9 — Plan rebuilt on every render without memo; filler loop does extra work

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: src/app/(tabs)/index.tsx, src/lib/day-plan.ts:260-280
- **Detail**: Fine today; grows with undated Q2 tasks after the S-03 import.
- **Fix**: `useMemo` the plan on its inputs; stop the filler loop once no best-hours gap is left.
- **Decision**: FIXED

### F10 — read-calendar parses the whole body before the size check

- **Severity**: 💬 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: supabase/functions/read-calendar/index.ts:24
- **Detail**: Only the signed-in owner can reach it, so the risk is low.
- **Fix**: Reject early when Content-Length is over ~6 MB.
- **Decision**: FIXED

## Triage (2026-12-18)

All ten fixed at the owner's request ("Fix all"). After the fixes: jest 234 passed, test:functions 33 passed, test:db PASS, typecheck, lint and build:web clean. F6 was resolved by recording the deviations in plan.md ("Deviations from this plan"), not by building done-in-slot.
