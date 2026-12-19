# AI Day Plan (S-05) — Plan Brief

> Full plan: `context/changes/ai-day-plan/plan.md`

## What & Why

The owner opens Kairos in the morning and sees today's plan: tasks ordered by priority, each in a time slot around meetings, ready to approve in under 5 minutes, re-flowing as the day changes. It proves the PRD's core rule ("the app decides what to do and when, based on priority") end to end (US-01, FR-021, FR-035).

## Starting Point

Today is a sorted list. Tasks already carry dates, times, duration and important/urgent; sync is generic, so new data kinds are cheap. There are no working hours, no meetings, no estimates, and no image handling.

## Desired End State

Today shows time slots between meetings, done tasks greyed in place, and a "Doesn't fit today" section. The owner approves, moves tasks up/down or pins times, and those choices survive re-flow. A work-calendar screenshot fills in the day's meetings; hours are set on the Account screen.

## Key Decisions Made

| Decision | Choice | Why |
| --- | --- | --- |
| Where the plan is built | On the device, rule-based | Instant on open, offline, free, testable; PRD already defines the order |
| Hours | Settings, work day 08:00–17:00, best hours default 08:00–11:00 | Owner's hours; simple |
| Untimed tasks | 30 min, shown "~30m" | Estimates come in S-19 |
| Approve/adjust | Separate synced plan record; tasks untouched | AI never overwrites task fields; nothing to undo |
| Tasks in the plan | Today's tasks, then undated important (Q2) tasks fill free best hours | Matches PRD's Q2-in-best-hours |
| Re-flow | Live, keeping approved order and pins; new tasks marked "new" | Always current, owner's choices stay |
| Meetings from screenshot | Claude Haiku reads; used at once, editable | Fast, mistakes easy to fix |
| Screenshot image | Compressed on device, never stored | Free-plan storage; work data not kept |
| Overflow | "Doesn't fit today" list only | Warnings/defer are S-07 |

## Scope

**In scope:** hours setting; meetings and day plans (synced, RLS, tested); planner; Today plan view with manual meetings; approve, move, pin; screenshot reading function and device flow.

**Out of scope:** overdue reasons and postpone counts (S-06), overbooked warnings and defer (S-07), Q4 deletion suggestions (S-21), estimates (S-19), week plan and calendar views (S-08/S-09), a server morning job, drag and drop, storing screenshots.

## Architecture / Approach

`buildDayPlan(tasks, meetings, settings, plan, now)` is a pure function run on every render and each minute. Three synced entities feed it: `setting` (hours), `meeting` (per day), `day_plan` (approved order, pins). The only AI is `read-calendar`, an owner-only edge function sending a compressed image to Claude Haiku 5.5 and returning meeting times; its failure never touches the plan.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Storage | Hours, meetings, day plans synced + Account fields | Turning `owner_settings` into a synced entity |
| 2. Planner + Today | Slots around meetings, overflow, live re-flow, manual meetings | Edge cases in placement rules |
| 3. Approve + adjust | Approve, move, pin, "new" marks | Keeping approved order sensible as tasks change |
| 4. Screenshot | Meetings read from a calendar image | Misreads; needs the Anthropic key in production |

**Prerequisites:** S-04 code (done locally). For phase 4 in production: the S-04 secrets.
**Estimated effort:** ~4 sessions, one per phase.

## Open Risks & Assumptions

- Production still lacks AI keys and the S-04 migrations; phases 1–3 need no AI, phase 4 can only be checked for real once `ANTHROPIC_API_KEY` is set.
- Haiku's reading of dense calendar screenshots is unverified; manual edit is the fallback.
- A 30-min default will misjudge many tasks until S-19.

## Success Criteria (Summary)

- Morning: the plan is on screen at open, approving takes under 5 minutes.
- Completing or adding a task re-flows the rest without losing the owner's moves and pins.
- A calendar screenshot turns into correct busy blocks, or fails clearly without affecting the plan.
