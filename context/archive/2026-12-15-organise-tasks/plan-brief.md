# Organise Tasks (S-02) — Plan Brief

> Full plan: `context/changes/organise-tasks/plan.md`
> Research: `context/changes/organise-tasks/research.md`

## What & Why

The owner needs to organise tasks the way they do in TickTick — folders, lists, tags, subtasks, checklists, start/due dates with durations — under the PRD's single priority model: the Eisenhower quadrant from importance + urgency, where the owner's marking always wins. This slice sets the priority model every later planner (S-04 auto-sort, S-05 day plan) reads, so it must be right before real tasks are imported in S-03.

## Starting Point

S-01 syncs one kind of data (tasks) offline-first with a per-field "later edit wins" merge, re-downloads everything on every sync, records edit times but not who made an edit, and uses a None/Low/Medium/High priority that conflicts with the PRD. A detail screen edits title, date/time and priority.

## Desired End State

Each task shows its quadrant (Q1–Q4); urgency follows the due date unless the owner marks it. Tasks have start and due dates/times and a duration, belong to a list (or the Inbox) inside folders, carry tags, and can hold one level of subtasks and a checklist. Quick capture understands `~list`, `#tag` and `!` marks. Sync handles every kind of data the same way, downloads only what changed, and records whether the owner or the AI set each field.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Priority model | Important (yes/no) + Urgent (auto/yes/no), quadrant derived | Matches the PRD's single model and lets urgency follow deadlines | Plan |
| Old priorities, `!` syntax | High → important+urgent, Medium → important, Low → not important | Keeps existing tasks meaningful | Plan |
| Unmarked urgency | Overdue or due within 2 working days (Mon–Fri, counting today) | The PRD rule, deterministic, no AI needed | Plan |
| Delivery | One change, five phases, each pushed on its own | Value lands early in small, reviewable deploys | Plan |
| Folders and lists | One level: folders → lists; no list = Inbox | Same shape as TickTick, so S-03 maps 1:1 | Plan |
| Subtasks and checklists | Both; subtasks one level deep and full tasks | Matches FR-011; S-21 can propose either | Plan |
| Tags | Flat, coloured, a set on the task (one field) | No extra sync entity for links | Plan |
| Capture syntax | `#tag` (creates if new), `~list` (must exist) | Organise while capturing, offline | Plan |
| Sync | One generic engine + incremental fetch first | New entities are cheap; egress stays low on Supabase Free | Research → Plan |
| Provenance | Per-field source now (`owner`); server blocks `ai` overwriting `owner` | Enforces the "AI never overwrites" rule from day one | Research → Plan |
| Start date | Optional start + due, duration; start brings a task onto Today | Matches TickTick and S-08 calendar blocks | Plan |
| Cross-field rules | Normalise in RPC and device, never reject | S-01 review F1 lesson | Research |

## Scope

**In scope:** generic sync with provenance and incremental fetch; importance/urgency/quadrant; start date/time and duration; folders, lists and Inbox; tags; one level of subtasks; checklists; `~list` and `#tag` capture; removing the S-01 compatibility layer at the end.

**Out of scope:** AI sorting and keywords (S-04); Calendar/Kanban/matrix views (S-08); recurrence and reminders (S-10); waiting-for (S-11); hard-deadline flag; nested folders/tags; deeper subtasks; drag reordering; holidays; TickTick import (S-03).

## Architecture / Approach

Every change becomes `{entity, row_id, edited_at, source, fields}` in one device outbox, sent to one RPC `apply_changes` that dispatches to per-entity merge functions with the same per-field rule as today plus "AI can't overwrite owner". Tables get an `updated_at` trigger; the device fetches rows changed since its server-time cursor (5-minute overlap) and does a full check at most daily. The device store is versioned and upgraded in place. References between rows (list, tags, parent) have no foreign keys; unknown references show as absent. The quadrant is a pure device-side function.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Sync groundwork | Generic engine, provenance, incremental fetch, store upgrade (no visible change) | Regressing offline capture or losing queued changes in the upgrade |
| 2. Priority and dates | Quadrants, start date/time, duration, Today by start date | Surprising quadrant moves; converting existing priorities |
| 3. Folders and lists | Inbox, folders, lists, list screens, `~list` | Delete-list + undo across devices |
| 4. Tags | Tags, `#tag`, chips, tag screen | Tag created offline before its task change |
| 5. Subtasks, checklists, cleanup | Subtasks, checklists; drop S-01 compat | Destructive cleanup while an old bundle is still cached |

**Prerequisites:** S-01 done; hosted migrations applied per phase with the owner's approval; the Pi backup running before phase 5's cleanup.
**Estimated effort:** ~5–7 sessions, one or two per phase; phase 1 is the largest.

## Open Risks & Assumptions

- A cached old app on the iPhone keeps working during S-02 only through the `apply_task_changes` wrapper; phase 5 must wait until every device shows the S-02 build.
- Quadrants can change overnight as due dates approach; this is intended and visible (with a reason), not hidden.
- Whole-field merges for tag sets and checklists can drop a concurrent offline edit from another device; acceptable for one owner.
- "Working days" ignore public holidays.

## Success Criteria (Summary)

- The owner can organise every active TickTick task the way they do today, and capture straight into lists and tags.
- Every task shows a quadrant that follows the PRD rule, and the owner's marking always wins.
- Offline capture and sync never lose a task, and sync egress stays small on Supabase Free.
